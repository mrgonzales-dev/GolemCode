import { randomUUID } from 'node:crypto';
import { existsSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { supportsBackgroundCompaction, withoutBackgroundCompaction } from '../providers/opencode/index.mjs';
import { Store } from '../storage/index.mjs';
import { prepareAttachments } from './attachments.mjs';
import { MAX_CHILD_DEPTH, applyRunEvent } from './events.mjs';
import { PERMISSION_LEVELS, normalizePermissionLevel, permissionLevel, permissionRules } from './permissions.mjs';
import {
  createProject,
  deleteProject,
  forgetProjectDraft,
  hydrateLoaded,
  isProjectDraft,
  listProjects,
  newChat,
  openChat,
  openProject,
  projectDraftsForSnapshot,
  removeChat,
  renameProject,
} from './projects.mjs';
import { interruptForClose, prepareRecoveryOnInit, resumeInterruptedTurn } from './recovery.mjs';
import {
  beginQueuedEdit,
  cancelQueuedEdit,
  drainQueue,
  editQueued,
  persistQueue,
  removeQueued,
  reorderQueued,
  scheduleDrain,
  sendMessage,
  sendQueuedNow,
  steerMessage,
} from './queue.mjs';
import { blankChat } from './state.mjs';
import { compact, finishCompaction, onCompactionEvent } from './compaction.mjs';

export { MAX_FILE_BYTES, MAX_FILES, prepareAttachments } from './attachments.mjs';
export { PERMISSION_LEVELS, permissionLevel, permissionRules } from './permissions.mjs';
export { CLOSE_INTERRUPTION, CONTINUATION_PROMPT, MAX_AUTO_RESUMES } from './recovery.mjs';
export { MAX_CHILD_DEPTH, MAX_PENDING_CHILD_EVENTS } from './events.mjs';

const sameModel = (a, b) => a?.providerID === b?.providerID && a?.id === b?.id;

export class Chat {
  constructor(adapter, path, directory, publish = () => {}) {
    this.adapter = adapter;
    this.path = path;
    this.publish = publish;
    this.defaultDirectory = directory;
    this.projects = [];
    this.projectDrafts = new Map();
    this.currentProjectId = null;
    this.current = blankChat(directory);
    this.records = [];
    this.models = [];
    this.connection = 'connecting';
    this.backgroundCompactionEnabled = true;
    this.followUpBehavior = 'steer';
    this.queueEdit = null;
    this.closing = false;
    this.resumePending = false;
  }

  async init() {
    try {
      try {
        this.store = new Store(this.path);
      } catch (error) {
        this.storageFailure = 'db';
        throw error;
      }
      const legacy = join(dirname(this.path), 'chats.json');
      try {
        this.store.importLegacy(legacy);
      } catch (error) {
        this.defaultDirectory = this.store.getMeta('default_directory') ?? this.defaultDirectory;
        this.storageFailure = 'legacy';
        throw error;
      }
      const data = this.store.load();
      this.backgroundCompactionEnabled = this.store.getMeta('background_compaction') !== 'off';
      this.adapter.configureBackgroundCompaction?.(this.backgroundCompactionEnabled);
      const followUp = this.store.getMeta('follow_up_behavior');
      if (followUp === 'steer' || followUp === 'queue') this.followUpBehavior = followUp;
      hydrateLoaded(this, data);
      prepareRecoveryOnInit(this);
      this.storageFailure = undefined;
    } catch {
      this.store?.close();
      this.store = undefined;
      this.projects = [];
      this.currentProjectId = null;
      this.current = blankChat(this.defaultDirectory);
      this.resumePending = false;
      this.storageError = 'Chat records could not be opened. The original file was preserved.';
      this.readOnlyRecords = true;
    }
    this.emit();
  }

  interruptForClose() {
    interruptForClose(this);
  }

  async resumeInterruptedTurn() {
    return resumeInterruptedTurn(this);
  }

  steerable() {
    return Boolean(
      this.run?.kind === 'prompt' &&
      this.run.accepted &&
      this.run.dispatched &&
      !this.run.stopping &&
      this.compaction?.status !== 'running',
    );
  }

  snapshot() {
    // Electron serializes the snapshot on IPC delivery; main never mutates the returned view.
    return {
      current: this.current,
      projects: this.projects,
      drafts: projectDraftsForSnapshot(this),
      currentProjectId: this.currentProjectId,
      models: this.models,
      version: this.version,
      permissions: PERMISSION_LEVELS,
      connection: this.connection,
      error: this.error,
      storageError: this.storageError,
      storageRecoverable: Boolean(this.readOnlyRecords),
      busy: Boolean(this.run || this.resumePending),
      resuming: Boolean(this.resumePending || this.run?.resume),
      canSteer: this.steerable(),
      followUpBehavior: this.followUpBehavior,
      compaction: this.compaction,
      backgroundCompaction: {
        enabled: this.backgroundCompactionEnabled,
        supported: supportsBackgroundCompaction(this.version),
      },
      history: this.records.map(({ id, projectId, title, updated, directory }) => ({
        id,
        projectId,
        title,
        updated,
        directory,
      })),
    };
  }

  emit() {
    this.publish(this.snapshot());
  }

  persist(action) {
    if (!this.store || this.readOnlyRecords) return;
    try {
      action(this.store);
      this.storageError = undefined;
    } catch {
      this.storageError = 'Could not save chat history to disk.';
    }
  }

  persistChat(chat = this.current) {
    if (isProjectDraft(this, chat.id)) return;
    this.persist((store) => store.saveChat(chat));
  }

  persistTurn(chat, turn) {
    this.persist((store) => store.saveTurn(chat.id, turn, chat.turns.indexOf(turn)));
  }

  persistItem(turn, item) {
    this.persist((store) => store.saveItem(turn.id, item, turn.items.indexOf(item)));
  }

  async recoverStorage() {
    if (!this.readOnlyRecords) return;
    if (this.run) throw new Error('Stop the running turn before recovering chat history.');
    this.store?.close();
    this.store = undefined;
    if (!this.storageMoved) {
      const suffix = '.corrupt-' + Date.now();
      const failure = this.storageFailure ?? 'db';
      const candidates =
        failure === 'legacy'
          ? [join(dirname(this.path), 'chats.json')]
          : [this.path, this.path + '-wal', this.path + '-shm'];
      const targets = candidates.filter((target) => existsSync(target));
      if (!targets.length) {
        this.storageError = 'Could not move the unreadable chat file aside.';
        this.emit();
        throw new Error(this.storageError);
      }
      const moved = [];
      try {
        for (const target of targets) {
          const backup = target + suffix;
          renameSync(target, backup);
          moved.push([target, backup]);
        }
        this.storageMoved = true;
      } catch {
        let rolledBack = true;
        for (const [target, backup] of moved.reverse()) {
          try {
            renameSync(backup, target);
          } catch {
            rolledBack = false;
          }
        }
        if (!rolledBack) this.storageMoved = true;
        this.storageError = 'Could not move the unreadable chat file aside.';
        this.emit();
        throw new Error(this.storageError);
      }
    }
    try {
      this.store = new Store(this.path);
    } catch {
      this.storageError = 'Chat records could not be opened. The original file was preserved.';
      this.emit();
      throw new Error(this.storageError);
    }
    this.storageMoved = false;
    this.storageError = undefined;
    this.storageFailure = undefined;
    this.readOnlyRecords = false;
    const data = this.store.load();
    this.compaction = undefined;
    this.queueEdit = null;
    this.resumePending = false;
    hydrateLoaded(this, data);
    for (const chat of this.records) {
      chat.queue ??= [];
      chat.queueHeld = Boolean(chat.queueHeld);
      if (chat.permission) chat.permission = permissionLevel(chat.permission);
      for (const turn of chat.turns) {
        if (turn.resumeAttempts === undefined) turn.resumeAttempts = 0;
      }
    }
    this.persist((store) => store.writeMeta('background_compaction', this.backgroundCompactionEnabled ? 'on' : 'off'));
    this.emit();
  }

  close() {
    this.closing = true;
    this.queueEdit = null;
    this.resumePending = false;
    if (this.run?.kind === 'compaction') this.finishCompaction(this.run, 'stopped');
    this.store?.close();
    this.store = undefined;
  }

  async refresh() {
    const directory = this.current.directory;
    const ticket = (this.catalogTicket = Symbol());
    this.connection = 'connecting';
    this.error = undefined;
    this.emit();
    try {
      const catalog = await this.adapter.catalog(directory);
      if (ticket !== this.catalogTicket) return;
      this.models = catalog.models;
      this.version = catalog.version;
      this.connection = 'ready';
    } catch (error) {
      if (ticket !== this.catalogTicket) return;
      this.connection = 'offline';
      this.error = error.message;
    }
    this.emit();
    if (this.connection === 'ready') {
      if (this.resumePending) void this.resumeInterruptedTurn();
      else this.scheduleDrain(this.current);
    }
  }

  setBackgroundCompaction(enabled) {
    if (typeof enabled !== 'boolean' || !supportsBackgroundCompaction(this.version)) {
      throw new Error('Background compaction requires OpenCode 2.3.1 or later.');
    }
    if (!enabled && withoutBackgroundCompaction(process.env.OPENCODE_CONFIG_CONTENT) === undefined) {
      throw new Error('Set compaction.background to false in your OpenCode configuration.');
    }
    if (!this.store || this.readOnlyRecords) throw new Error('Could not save the background compaction setting.');
    this.store.writeMeta('background_compaction', enabled ? 'on' : 'off');
    this.backgroundCompactionEnabled = enabled;
    this.adapter.configureBackgroundCompaction?.(enabled);
    this.emit();
  }

  listProjects() {
    return listProjects(this);
  }

  createProject(input) {
    return createProject(this, input);
  }

  renameProject(id, title) {
    return renameProject(this, id, title);
  }

  deleteProject(id, options) {
    return deleteProject(this, id, options);
  }

  openProject(id) {
    openProject(this, id);
  }

  newChat(projectId = this.currentProjectId) {
    newChat(this, projectId);
  }

  open(id, directory) {
    openChat(this, id, directory);
  }

  remove(id) {
    removeChat(this, id);
  }

  rename(id, title) {
    const chat = this.records.find((record) => record.id === id);
    if (!chat) throw new Error('Chat is unavailable.');
    const clean = String(title ?? '')
      .trim()
      .replace(/\s+/g, ' ');
    if (!clean || clean.length > 80) throw new Error('Name the chat in under 80 characters.');
    chat.title = clean;
    this.persistChat();
    this.emit();
  }

  resolveModel(input) {
    const entry = this.models.find((model) => sameModel(model, input));
    if (!entry) throw new Error('Choose an available model.');
    if (input.variant && !entry.variants.includes(input.variant)) throw new Error('This effort is unavailable.');
    return {
      entry,
      selection: { providerID: entry.providerID, id: entry.id, ...(input.variant ? { variant: input.variant } : {}) },
    };
  }

  pick(selection) {
    if (this.run || this.resumePending) throw new Error('Stop the running turn before changing models.');
    this.current.selection = this.resolveModel(selection).selection;
    this.persistChat();
    this.emit();
  }

  async setPermission(level) {
    if (this.resumePending) throw new Error('Stop the running turn before changing permissions.');
    const normalized = normalizePermissionLevel(level);
    this.current.permission = normalized;
    this.error = undefined;
    this.persistChat();
    if (this.current.session) {
      try {
        await this.adapter.setPermissions(this.current.session, permissionRules(level));
      } catch (error) {
        if (error.status !== 404) this.error = error.message;
      }
    }
    this.emit();
  }

  setFollowUpBehavior(value) {
    if (value !== 'steer' && value !== 'queue') throw new Error('Choose a valid follow-up behavior.');
    this.followUpBehavior = value;
    this.persist((store) => store.writeMeta('follow_up_behavior', value));
    this.emit();
  }

  resolveMessage({ text, attachments = [], model }) {
    const { entry, selection } = this.resolveModel(model);
    const prompt = String(text ?? '').trim();
    if (prompt.length > 64_000) throw new Error('Keep the message under 64,000 characters.');
    const { files, names, context } = prepareAttachments(attachments, entry.images);
    if (!prompt && !names.length) throw new Error('Enter a message or attach a file.');
    const normalized = names.map((name, index) => ({
      name,
      bytes: Uint8Array.from(attachments[index].bytes),
    }));
    return { entry, selection, prompt, files, names, context, attachments: normalized };
  }

  persistQueue(chatRecord = this.current) {
    persistQueue(this, chatRecord);
  }

  beginQueuedEdit(id) {
    return beginQueuedEdit(this, id);
  }

  cancelQueuedEdit() {
    cancelQueuedEdit(this);
  }

  removeQueued(id) {
    removeQueued(this, id);
  }

  editQueued(id, input) {
    return editQueued(this, id, input);
  }

  reorderQueued(id, beforeId) {
    reorderQueued(this, id, beforeId);
  }

  scheduleDrain(chatRecord = this.current) {
    scheduleDrain(this, chatRecord);
  }

  async drainQueue() {
    return drainQueue(this);
  }

  async sendQueuedNow(id) {
    return sendQueuedNow(this, id);
  }

  async steerMessage(run, prepared, options) {
    return steerMessage(this, run, prepared, options);
  }

  async send(input) {
    return sendMessage(this, input);
  }

  async startTurn({ entry, selection, prompt, files, names, context }, chat = this.current) {
    if (this.closing) throw new Error('GolemCode is closing.');
    const wasHeld = chat.queueHeld;
    if (chat.queueHeld) {
      chat.queueHeld = false;
      this.persistChat(chat);
    }
    const turn = {
      id: randomUUID(),
      text: prompt,
      attachments: names,
      items: [],
      status: 'running',
      model: entry.name,
      created: Date.now(),
    };
    const run = {
      kind: 'prompt',
      chat,
      turn,
      seen: new Set(),
      children: new Set(),
      pending: new Map(),
      resolving: new Set(),
      parents: new Map(),
      steers: new Map(),
      dispatched: false,
      accepted: false,
    };
    this.compaction = undefined;
    this.run = run;
    this.emit();

    try {
      this.error = undefined;
      run.events = await this.adapter.connectEvents(
        (event) => this.event(run, event),
        (error) => {
          run.lost = error;
          if (run.accepted) void this.recover(run);
        },
      );
      if (!chat.session)
        chat.session = await this.adapter.create(chat.directory, selection, permissionRules(chat.permission));
      else {
        try {
          if (await this.adapter.active(chat.session))
            throw new Error('OpenCode is still running this chat. Try again shortly.');
          await this.adapter.select(chat.session, selection);
          await this.adapter.setPermissions(chat.session, permissionRules(chat.permission));
        } catch (error) {
          if (error.status !== 404) throw error;
          chat.session = await this.adapter.create(chat.directory, selection, permissionRules(chat.permission));
        }
      }
      if (run.lost) throw run.lost;
      if (run.cancelled) throw new Error('Send stopped.');
      run.dispatched = true;
      const userText = [prompt, context].filter(Boolean).join('\n\n') || 'See attached image.';
      await this.adapter.prompt(chat.session, { text: userText, ...(files.length ? { files } : {}) });
      run.accepted = true;
      chat.turns.push(turn);
      chat.selection = selection;
      if (chat.turns.length === 1) chat.title = (prompt || names[0]).replace(/\s+/g, ' ').slice(0, 58);
      chat.updated = Date.now();
      this.records = [chat, ...this.records.filter((record) => record !== chat)];
      forgetProjectDraft(this, chat.id);
      this.persist((store) => store.setCurrent(chat.id));
      this.persistChat(chat);
      this.persistTurn(chat, turn);
      if (run.result) this.finish(run, ...run.result);
      else if (run.lost) void this.recover(run);
      else if (run.cancelled) void this.stop().catch(() => {});
      this.emit();
      return { sent: true };
    } catch (error) {
      run.events?.close();
      if (this.run === run) this.run = undefined;
      if (wasHeld && !chat.queueHeld) {
        chat.queueHeld = true;
        this.persistChat(chat);
      }
      this.emit();
      throw error;
    }
  }

  async recover(run) {
    try {
      await this.adapter.stop(run.chat.session);
    } catch {
      /* A lost process may already be gone. */
    }
    this.finish(run, 'failed', 'The OpenCode event stream disconnected. Review the partial reply and try again.');
  }

  async compact(model) {
    return compact(this, model);
  }

  onCompactionEvent(run, event) {
    onCompactionEvent(this, run, event);
  }

  finishCompaction(run, status, message) {
    finishCompaction(this, run, status, message);
  }

  finish(run, status, error) {
    if (this.run !== run) return;
    if (!run.accepted) {
      run.result = [status, error];
      return;
    }
    run.events?.close();
    run.turn.status = status;
    run.turn.finished = Date.now();
    run.turn.error = error;
    const pendingSteers = [];
    for (const item of run.turn.items) {
      if (item.kind === 'steer') {
        if (item.status === 'pending') {
          item.status = 'cancelled';
          pendingSteers.push(item.id.slice('steer:'.length));
        }
        continue;
      }
      if (item.status === 'pending' || item.status === 'running') {
        item.status =
          status === 'completed' && (item.kind === 'tool' || item.kind === 'reasoning') ? 'completed' : 'stopped';
      }
      if (item.kind === 'reasoning' && item.finished === undefined) item.finished = run.turn.finished;
    }
    this.run = undefined;
    if (this.compaction?.status === 'running') this.compaction = undefined;
    this.persistChat(run.chat);
    this.persistTurn(run.chat, run.turn);
    this.emit();
    this.scheduleDrain(run.chat);
    run.steers.clear();
    if (pendingSteers.length && typeof this.adapter.cancelInbox === 'function') {
      for (const inboxID of pendingSteers) {
        void Promise.resolve(this.adapter.cancelInbox(run.chat.session, inboxID)).catch(() => {});
      }
    }
  }

  markChild(run, id) {
    if (!id || run.children.has(id)) return;
    run.children.add(id);
    const buffered = run.pending.get(id);
    run.pending.delete(id);
    if (!buffered?.length) return;
    if (this.run !== run || run.result) return;
    for (const bufferedEvent of buffered) this.event(run, bufferedEvent);
  }

  parentOf(run, id) {
    if (typeof this.adapter.session !== 'function') return Promise.resolve(null);
    let lookup = run.parents.get(id);
    if (!lookup) {
      lookup = Promise.resolve()
        .then(() => this.adapter.session(id))
        .then((info) => {
          const parent = info?.parentID ?? info?.info?.parentID;
          return typeof parent === 'string' ? parent : null;
        })
        .catch(() => null);
      run.parents.set(id, lookup);
    }
    return lookup;
  }

  async adoptSession(run, start) {
    try {
      const chain = [];
      const visited = new Set();
      let current = start;
      let reached = false;
      for (let level = 0; level <= MAX_CHILD_DEPTH; level += 1) {
        if (!current) break;
        if (current === run.chat.session || run.children.has(current)) {
          reached = true;
          break;
        }
        if (level === MAX_CHILD_DEPTH || visited.has(current)) break;
        visited.add(current);
        chain.push(current);
        current = await this.parentOf(run, current);
      }
      if (this.run !== run || run.result) return;
      if (!reached) {
        run.pending.delete(start);
        return;
      }
      for (const id of chain.reverse()) this.markChild(run, id);
    } finally {
      run.resolving.delete(start);
    }
  }

  event(run, event) {
    applyRunEvent(this, run, event);
  }

  async stop() {
    if (this.resumePending) {
      this.resumePending = false;
      const chat = this.current;
      const turn = chat?.turns?.at(-1);
      if (chat && turn?.status === 'interrupted') {
        turn.status = 'stopped';
        turn.finished = Date.now();
        delete turn.error;
        this.persistTurn(chat, turn);
      }
      if (chat && chat.queue?.length) chat.queueHeld = true;
      if (chat) this.persistChat(chat);
      this.emit();
      return;
    }
    const run = this.run;
    if (!run) return;
    run.cancelled = true;
    if (this.current?.queue?.length) {
      this.current.queueHeld = true;
      this.persistChat(this.current);
    }
    if (run.kind === 'compaction' && !run.dispatched) {
      this.finishCompaction(run, 'stopped');
      return;
    }
    if (!run.dispatched) {
      if (run.resume) this.finish(run, 'stopped');
      return;
    }
    if (!run.accepted) return;
    if (run.stopping) return;
    run.stopping = true;
    try {
      await this.adapter.stop(run.chat.session);
    } catch {
      /* Finish locally even if the server cannot be interrupted. */
    }
    if (run.kind === 'compaction') this.finishCompaction(run, 'stopped');
    else this.finish(run, 'stopped');
  }

  async reply({ id, decision, answer }) {
    const run = this.run;
    const item = run?.turn?.items.find((item) => item.id === id && item.status === 'pending');
    if (!item || !['form', 'permission'].includes(item.kind) || item.replying) return;
    if (item.kind === 'permission' && !['once', 'always', 'reject'].includes(decision))
      throw new Error('Select an approval decision.');
    if (item.kind === 'form' && answer !== null && (typeof answer !== 'object' || Array.isArray(answer))) {
      throw new Error('Enter an answer.');
    }
    item.replying = true;
    this.emit();
    try {
      await this.adapter.reply(item.session, item.kind, id, item.kind === 'form' ? answer : decision);
      item.status = decision === 'reject' || answer === null ? 'declined' : 'completed';
      this.persistItem(run.turn, item);
    } finally {
      delete item.replying;
      this.emit();
    }
  }
}
