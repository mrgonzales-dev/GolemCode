import { randomUUID } from 'node:crypto';
import { existsSync, renameSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { supportsBackgroundCompaction, withoutBackgroundCompaction } from './opencode.mjs';
import { defaultProjectTitle, normalizeProjectTitle, normalizeWorkspaceRoot, sameWorkspaceRoot } from './projects.mjs';
import { Store } from './store.mjs';

export const MAX_FILES = 6;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TEXT_BYTES = 128 * 1024;
const COMPACTION_TIMEOUT = 120_000;
const MISSING_SESSION = 'OpenCode could not find this session. Start a new chat to continue.';
export const CLOSE_INTERRUPTION = 'GolemCode closed before this turn finished.';
export const CONTINUATION_PROMPT =
  'Continue where you left off. Your last turn was cut short, so a command or other action it started may have finished or may still be running. Before you repeat one that changes state, confirm it did not take effect and is not still running; if you cannot tell, say so instead of repeating it.';
export const MAX_AUTO_RESUMES = 3;
const AUTO_RESUME_CAP_ERROR = 'GolemCode closed while resuming this turn too many times.';
const AUTO_RESUME_MODEL_ERROR = 'The model used by this turn is no longer available.';
const AUTO_RESUME_SESSION_ERROR = 'OpenCode could not find this session to continue.';
const AUTO_RESUME_ACTIVE_ERROR = 'OpenCode is still running this chat. Review it before trying again.';
const NOTICE_TEXT = 'Resumed after GolemCode closed';

function interruptTurnState(turn, now, message) {
  turn.status = 'interrupted';
  turn.finished = now;
  turn.error = message;
  const pendingSteers = [];
  for (const item of turn.items) {
    if (item.kind === 'steer') {
      if (item.status === 'pending') {
        item.status = 'cancelled';
        pendingSteers.push(item.id.slice('steer:'.length));
      }
      continue;
    }
    if (item.status === 'pending' || item.status === 'running') item.status = 'stopped';
    if (item.kind === 'reasoning' && item.finished === undefined) item.finished = now;
  }
  return pendingSteers;
}
const imageSignatures = {
  'image/png': (bytes) => bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  'image/jpeg': (bytes) => bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255,
  'image/gif': (bytes) => /^GIF8[79]a/.test(bytes.subarray(0, 6).toString()),
  'image/webp': (bytes) => bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP',
};

export function prepareAttachments(attachments, supportsImages) {
  if (!Array.isArray(attachments) || attachments.length > MAX_FILES) throw new Error('Attach up to six files.');
  const files = [];
  const names = [];
  const notes = [];
  let textBytes = 0;
  for (const attachment of attachments) {
    const name = basename(String(attachment.name)).slice(0, 200);
    const bytes = Buffer.from(attachment.bytes);
    if (bytes.length > MAX_FILE_BYTES) throw new Error('Each image must be 5 MB or smaller.');
    names.push(name);
    const mime = Object.keys(imageSignatures).find((type) => imageSignatures[type](bytes));
    if (mime) {
      if (!supportsImages) throw new Error('This model does not accept images. Choose a vision-capable model.');
      files.push({ name, uri: 'data:' + mime + ';base64,' + bytes.toString('base64') });
      continue;
    }
    if (/^\.(png|jpe?g|gif|webp|svg)$/i.test(extname(name))) throw new Error(name + ' is not a supported image.');
    textBytes += bytes.length;
    if (textBytes > MAX_TEXT_BYTES) throw new Error('Attached text files must total 128 KB or less.');
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new Error(name + ' is not a UTF-8 text file or supported image.');
    }
    if (text.includes('\0')) throw new Error(name + ' is not a UTF-8 text file or supported image.');
    notes.push({ name, text });
  }
  return { files, names, context: notes.length ? 'Attached text files (JSON):\n' + JSON.stringify(notes) : '' };
}

const sameModel = (a, b) => a?.providerID === b?.providerID && a?.id === b?.id;

const TOOL_OUTPUT_LIMIT = 20_000;
export const MAX_CHILD_DEPTH = 5;
export const MAX_PENDING_CHILD_EVENTS = 500;
function toolOutput(content) {
  if (!Array.isArray(content)) return undefined;
  const text = content
    .map((part) => {
      if (part?.type === 'text') return part.text;
      if (part?.type === 'file') return '[file: ' + (part.name || part.uri || 'attachment') + ']';
      return undefined;
    })
    .filter(Boolean)
    .join('\n');
  return text ? text.slice(0, TOOL_OUTPUT_LIMIT) : undefined;
}
const finalStates = {
  'session.execution.succeeded': 'completed',
  'session.execution.failed': 'failed',
  'session.execution.interrupted': 'stopped',
};

export const PERMISSION_LEVELS = [
  { id: 'supervised', label: 'Supervised', hint: 'Ask before commands, edits, and outside files', isDefault: true },
  { id: 'auto-accept-edits', label: 'Auto-accept edits', hint: 'Apply edits freely, ask before shell commands' },
  { id: 'full-access', label: 'Full access', hint: 'Approve everything, never ask questions' },
];

const PERMISSION_RULES = {
  supervised: [
    { action: 'shell', resource: '*', effect: 'ask' },
    { action: 'edit', resource: '*', effect: 'ask' },
    { action: 'external_directory', resource: '*', effect: 'ask' },
  ],
  'auto-accept-edits': [
    { action: 'shell', resource: '*', effect: 'ask' },
    { action: 'edit', resource: '*', effect: 'allow' },
    { action: 'external_directory', resource: '*', effect: 'ask' },
  ],
  'full-access': [
    { action: '*', resource: '*', effect: 'allow' },
    { action: 'question', resource: '*', effect: 'deny' },
  ],
};

const LEGACY_PERMISSIONS = { ask: 'supervised', auto: 'full-access', autonomous: 'full-access' };

export function permissionLevel(level) {
  return LEGACY_PERMISSIONS[level] ?? (PERMISSION_RULES[level] ? level : 'supervised');
}

export function permissionRules(level) {
  return PERMISSION_RULES[permissionLevel(level)];
}

function blank(directory, projectId = null) {
  return {
    id: randomUUID(),
    projectId,
    directory,
    title: 'New chat',
    updated: Date.now(),
    turns: [],
    queue: [],
    queueHeld: false,
  };
}

export class Chat {
  constructor(adapter, path, directory, publish = () => {}) {
    this.adapter = adapter;
    this.path = path;
    this.publish = publish;
    this.defaultDirectory = directory;
    this.projects = [];
    this.currentProjectId = null;
    this.current = blank(directory);
    this.records = [];
    this.models = [];
    this.connection = 'connecting';
    this.backgroundCompactionEnabled = true;
    this.followUpBehavior = 'steer';
    this.queueEdit = null;
    this.closing = false;
    this.resumePending = false;
  }

  fallbackRoot() {
    try {
      return normalizeWorkspaceRoot(this.defaultDirectory);
    } catch {
      return '/';
    }
  }

  saveProjectRecord(project) {
    if (!this.store || this.readOnlyRecords) throw new Error('Could not save project records.');
    try {
      this.store.saveProject(project);
      this.storageError = undefined;
    } catch (error) {
      this.storageError = 'Could not save chat history to disk.';
      throw error;
    }
  }

  ensureProjectForRoot(root, { title } = {}) {
    const existing = this.projects.find((project) => sameWorkspaceRoot(project.workspaceRoot, root));
    if (existing) return { project: existing, created: false };
    const cleanTitle =
      title === undefined || title === null || String(title).trim() === ''
        ? defaultProjectTitle(root)
        : normalizeProjectTitle(title);
    const now = Date.now();
    const project = {
      id: randomUUID(),
      title: cleanTitle,
      workspaceRoot: root,
      created: now,
      updated: now,
    };
    this.saveProjectRecord(project);
    this.projects = [project, ...this.projects];
    return { project, created: true };
  }

  ensureDefaultProject() {
    let root;
    try {
      root = normalizeWorkspaceRoot(this.defaultDirectory);
    } catch {
      root = '/';
    }
    return this.ensureProjectForRoot(root).project;
  }

  hydrateLoaded(data) {
    this.projects = Array.isArray(data.projects) ? data.projects : [];
    this.records = data.records ?? [];
    if (this.projects.length === 0) {
      if (data.defaultDirectory) this.defaultDirectory = data.defaultDirectory;
      const project = this.ensureDefaultProject();
      this.currentProjectId = project.id;
    } else {
      if (data.defaultDirectory) this.defaultDirectory = data.defaultDirectory;
      const currentChat = this.records.find((chat) => chat.id === data.currentId);
      const project =
        this.projects.find((entry) => entry.id === data.currentProjectId) ??
        this.projects.find((entry) => entry.id === currentChat?.projectId) ??
        this.projects[0];
      this.currentProjectId = project.id;
    }
    this.current =
      this.records.find((chat) => chat.id === data.currentId) ??
      blank(
        this.projects.find((project) => project.id === this.currentProjectId)?.workspaceRoot ?? this.fallbackRoot(),
        this.currentProjectId,
      );
    this.persist((store) => store.setCurrentProject(this.currentProjectId));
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
      this.hydrateLoaded(data);
      for (const chat of this.records) {
        chat.queue ??= [];
        chat.queueHeld = Boolean(chat.queueHeld);
        if (chat.permission) chat.permission = permissionLevel(chat.permission);
        for (const turn of chat.turns) {
          if (turn.resumeAttempts === undefined) turn.resumeAttempts = 0;
          let changed = false;
          if (turn.status === 'running') {
            interruptTurnState(turn, Date.now(), CLOSE_INTERRUPTION);
            changed = true;
          } else {
            for (const item of turn.items) {
              if (item.kind === 'steer' && item.status === 'pending') {
                item.status = 'cancelled';
                changed = true;
              } else if (item.kind !== 'steer' && (item.status === 'pending' || item.status === 'running')) {
                item.status = 'stopped';
                changed = true;
              }
            }
          }
          if (changed) this.persistTurn(chat, turn);
        }
      }
      this.resumePending = false;
      const latestTurn = this.current?.turns?.at(-1);
      if (latestTurn?.status === 'interrupted') {
        this.current.queueHeld = true;
        this.persistChat(this.current);
        if ((latestTurn.resumeAttempts ?? 0) >= MAX_AUTO_RESUMES) {
          latestTurn.status = 'failed';
          latestTurn.finished = Date.now();
          latestTurn.error = AUTO_RESUME_CAP_ERROR;
          this.persistTurn(this.current, latestTurn);
        } else {
          this.resumePending = true;
        }
      }
      this.storageFailure = undefined;
    } catch {
      this.store?.close();
      this.store = undefined;
      this.projects = [];
      this.currentProjectId = null;
      this.current = blank(this.defaultDirectory);
      this.resumePending = false;
      this.storageError = 'Chat records could not be opened. The original file was preserved.';
      this.readOnlyRecords = true;
    }
    this.emit();
  }

  markTurnFailed(chat, turn, message) {
    turn.status = 'failed';
    turn.finished = Date.now();
    turn.error = message;
    this.persistChat(chat);
    this.persistTurn(chat, turn);
    this.emit();
  }

  interruptForClose() {
    const run = this.run;
    if (!run || run.kind !== 'prompt' || !run.accepted) return;
    run.events?.close();
    const chat = run.chat;
    const pendingSteers = interruptTurnState(run.turn, Date.now(), CLOSE_INTERRUPTION);
    this.run = undefined;
    if (this.compaction?.status === 'running') this.compaction = undefined;
    if (chat.queue?.length) chat.queueHeld = true;
    this.persistChat(chat);
    this.persistTurn(chat, run.turn);
    run.steers.clear();
    if (pendingSteers.length && typeof this.adapter.cancelInbox === 'function') {
      for (const inboxID of pendingSteers) {
        void Promise.resolve(this.adapter.cancelInbox(chat.session, inboxID)).catch(() => {});
      }
    }
    this.emit();
  }

  async resumeInterruptedTurn() {
    if (this.closing || this.readOnlyRecords || this.run || !this.resumePending) {
      return { resumed: false };
    }
    const chat = this.current;
    const turn = chat?.turns?.at(-1);
    if (!chat || !turn || turn.status !== 'interrupted') {
      this.resumePending = false;
      this.emit();
      return { resumed: false };
    }
    if ((turn.resumeAttempts ?? 0) >= MAX_AUTO_RESUMES) {
      this.resumePending = false;
      this.markTurnFailed(chat, turn, AUTO_RESUME_CAP_ERROR);
      return { resumed: false };
    }
    const session = chat.session;
    if (!session) {
      this.resumePending = false;
      this.markTurnFailed(chat, turn, AUTO_RESUME_SESSION_ERROR);
      return { resumed: false };
    }
    let selection;
    try {
      ({ selection } = this.resolveModel(chat.selection));
    } catch {
      this.resumePending = false;
      this.markTurnFailed(chat, turn, AUTO_RESUME_MODEL_ERROR);
      return { resumed: false };
    }

    turn.resumeAttempts = (turn.resumeAttempts ?? 0) + 1;
    turn.status = 'running';
    delete turn.finished;
    delete turn.error;
    turn.items.push({
      id: 'resume:' + randomUUID(),
      kind: 'notice',
      status: 'completed',
      text: NOTICE_TEXT,
      created: Date.now(),
    });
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
      accepted: true,
      resume: true,
    };
    this.compaction = undefined;
    this.resumePending = false;
    this.run = run;
    this.persistChat(chat);
    this.persistTurn(chat, turn);
    this.emit();

    const fail = (message) => {
      if (this.run !== run) return;
      run.events?.close();
      this.run = undefined;
      this.markTurnFailed(chat, turn, message);
    };

    try {
      run.events = await this.adapter.connectEvents(
        (event) => this.event(run, event),
        (error) => {
          run.lost = error;
          if (run.accepted) void this.recover(run);
        },
      );
      if (this.run !== run || run.cancelled) return { resumed: false };
      if (await this.adapter.active(session)) {
        fail(AUTO_RESUME_ACTIVE_ERROR);
        return { resumed: false };
      }
      if (this.run !== run || run.cancelled) return { resumed: false };
      await this.adapter.select(session, selection);
      if (this.run !== run || run.cancelled) return { resumed: false };
      await this.adapter.setPermissions(session, permissionRules(chat.permission));
      if (this.run !== run || run.cancelled) return { resumed: false };
      run.dispatched = true;
      await this.adapter.prompt(session, { text: CONTINUATION_PROMPT });
      if (this.run !== run) return { resumed: true };
      if (run.result) this.finish(run, ...run.result);
      else if (run.lost) void this.recover(run);
      else if (run.cancelled) void this.stop().catch(() => {});
      else {
        this.persistTurn(chat, turn);
        this.emit();
      }
      return { resumed: true };
    } catch (error) {
      if (this.run !== run) return { resumed: false };
      const message =
        error?.status === 404 ? AUTO_RESUME_SESSION_ERROR : error?.message || 'GolemCode could not resume this turn.';
      fail(message);
      return { resumed: false };
    }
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
    this.hydrateLoaded(data);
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

  activateChat(chat) {
    const changed = chat.directory !== this.current.directory;
    this.compaction = undefined;
    this.queueEdit = null;
    this.current = chat;
    if (chat.projectId) this.currentProjectId = chat.projectId;
    this.persist((store) => {
      store.setCurrent(chat.id);
      if (this.currentProjectId) store.setCurrentProject(this.currentProjectId);
    });
    if (changed || this.connection === 'offline') {
      this.models = [];
      void this.refresh();
    } else this.emit();
  }

  sortProjects() {
    this.projects.sort((left, right) => right.updated - left.updated || right.created - left.created);
  }

  listProjects() {
    return this.projects;
  }

  createProject({ workspaceRoot, title } = {}) {
    const root = normalizeWorkspaceRoot(workspaceRoot, { mustExist: true });
    const result = this.ensureProjectForRoot(root, { title });
    this.emit();
    return result;
  }

  renameProject(id, title) {
    const project = this.projects.find((entry) => entry.id === id);
    if (!project) throw new Error('Project is unavailable.');
    const clean = normalizeProjectTitle(title);
    const updated = { ...project, title: clean, updated: Date.now() };
    this.saveProjectRecord(updated);
    this.projects = this.projects.map((entry) => (entry.id === id ? updated : entry));
    this.sortProjects();
    this.emit();
    return updated;
  }

  deleteProject(id, { force = false } = {}) {
    if (this.run || this.resumePending) throw new Error('Stop the running turn before deleting a project.');
    const project = this.projects.find((entry) => entry.id === id);
    if (!project) throw new Error('Project is unavailable.');
    const chats = this.records.filter((chat) => chat.projectId === id);
    if (chats.length > 0 && force !== true) {
      throw new Error('Project still has chats. Delete them first or confirm removing its chats.');
    }
    if (!this.store || this.readOnlyRecords) throw new Error('Could not save project records.');
    let deletedChatIds;
    try {
      deletedChatIds = this.store.deleteProjectWithChats(id);
      this.storageError = undefined;
    } catch (error) {
      this.storageError = 'Could not save chat history to disk.';
      this.emit();
      throw error;
    }
    this.records = this.records.filter((chat) => chat.projectId !== id);
    this.projects = this.projects.filter((entry) => entry.id !== id);
    const deletedCurrent = id === this.currentProjectId || id === this.current.projectId;
    if (deletedCurrent) {
      const nextProject = this.projects[0] ?? this.ensureDefaultProject();
      const nextChat = this.records.find((chat) => chat.projectId === nextProject.id);
      const target = nextChat ?? blank(nextProject.workspaceRoot, nextProject.id);
      this.currentProjectId = nextProject.id;
      this.activateChat(target);
    } else this.emit();
    return { id, deletedChatIds };
  }

  openProject(id) {
    if (this.run || this.resumePending) throw new Error('Stop the running turn before changing projects.');
    const project = this.projects.find((entry) => entry.id === id);
    if (!project) throw new Error('Project is unavailable.');
    const existing = this.records.find((chat) => chat.projectId === id);
    const chat = existing ?? blank(project.workspaceRoot, project.id);
    this.currentProjectId = project.id;
    this.activateChat(chat);
  }

  open(id, directory) {
    if (this.run || this.resumePending) throw new Error('Stop the running turn before changing chats.');
    if (id) {
      const chat = this.records.find((record) => record.id === id);
      if (!chat) throw new Error('Chat is unavailable.');
      const project = this.projects.find((entry) => entry.id === chat.projectId);
      if (!project) throw new Error('Project is unavailable.');
      chat.directory = project.workspaceRoot;
      this.currentProjectId = project.id;
      this.activateChat(chat);
      return;
    }
    let project;
    if (directory !== undefined && directory !== null) {
      const root = normalizeWorkspaceRoot(directory, { mustExist: true });
      project = this.ensureProjectForRoot(root).project;
    } else {
      project =
        this.projects.find((entry) => entry.id === this.currentProjectId) ??
        this.projects.find((entry) => entry.id === this.current.projectId) ??
        this.ensureDefaultProject();
    }
    const chat = blank(project.workspaceRoot, project.id);
    this.currentProjectId = project.id;
    this.activateChat(chat);
  }

  remove(id) {
    if ((this.run || this.resumePending) && id === this.current.id) {
      throw new Error('Stop the running turn before deleting this chat.');
    }
    const index = this.records.findIndex((record) => record.id === id);
    if (index === -1) throw new Error('Chat is unavailable.');
    const [removed] = this.records.splice(index, 1);
    this.persist((store) => store.deleteChat(id));
    if (removed.id === this.current.id) {
      this.compaction = undefined;
      const project =
        this.projects.find((entry) => entry.id === removed.projectId) ??
        this.projects.find((entry) => entry.id === this.currentProjectId) ??
        this.projects[0] ??
        this.ensureDefaultProject();
      const nextChat = this.records.find((chat) => chat.projectId === project.id);
      const target = nextChat ?? blank(project.workspaceRoot, project.id);
      this.currentProjectId = project.id;
      this.activateChat(target);
    } else this.emit();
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
    const normalized = LEGACY_PERMISSIONS[level] ?? level;
    if (!PERMISSION_RULES[normalized]) throw new Error('Unknown permission level.');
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

  persistQueue(chat = this.current) {
    this.persist((store) => store.saveQueue(chat));
  }

  enqueuePrepared(prepared, chat = this.current) {
    const item = {
      id: randomUUID(),
      text: prepared.prompt,
      attachments: prepared.attachments,
      selection: prepared.selection,
      created: Date.now(),
    };
    chat.queue.push(item);
    this.persistQueue(chat);
    this.emit();
    return item;
  }

  prepareQueued(item) {
    return this.resolveMessage({ text: item.text, attachments: item.attachments, model: item.selection });
  }

  beginQueuedEdit(id) {
    const chat = this.current;
    const item = chat.queue.find((entry) => entry.id === id);
    if (!item) throw new Error('Queued message is unavailable.');
    if (this.queueEdit && (this.queueEdit.chatId !== chat.id || this.queueEdit.id !== id))
      throw new Error('Finish editing the other queued message first.');
    this.queueEdit = { chatId: chat.id, id };
    this.emit();
    return item;
  }

  cancelQueuedEdit() {
    if (!this.queueEdit) return;
    this.queueEdit = null;
    this.emit();
    this.scheduleDrain(this.current);
  }

  removeQueued(id) {
    const chat = this.current;
    const index = chat.queue.findIndex((item) => item.id === id);
    if (index === -1) throw new Error('Queued message is unavailable.');
    chat.queue.splice(index, 1);
    if (this.queueEdit?.chatId === chat.id && this.queueEdit.id === id) this.queueEdit = null;
    this.persistQueue(chat);
    this.emit();
  }

  editQueued(id, { text, attachments = [] } = {}) {
    const chat = this.current;
    const item = chat.queue.find((entry) => entry.id === id);
    if (!item) throw new Error('Queued message is unavailable.');
    const prepared = this.resolveMessage({ text, attachments, model: item.selection });
    item.text = prepared.prompt;
    item.attachments = prepared.attachments;
    const wasEditing = this.queueEdit?.chatId === chat.id && this.queueEdit.id === id;
    if (wasEditing) this.queueEdit = null;
    this.persistQueue(chat);
    this.emit();
    if (wasEditing) this.scheduleDrain(chat);
    return item;
  }

  reorderQueued(id, beforeId) {
    const chat = this.current;
    const from = chat.queue.findIndex((item) => item.id === id);
    if (from === -1) throw new Error('Queued message is unavailable.');
    if (beforeId === id) return;
    if (beforeId != null && !chat.queue.some((item) => item.id === beforeId))
      throw new Error('Queued message is unavailable.');
    const [item] = chat.queue.splice(from, 1);
    if (beforeId == null) chat.queue.push(item);
    else {
      const target = chat.queue.findIndex((entry) => entry.id === beforeId);
      chat.queue.splice(target, 0, item);
    }
    this.persistQueue(chat);
    this.emit();
  }

  scheduleDrain(chat = this.current) {
    if (this.closing || chat !== this.current || chat.queueHeld || !chat.queue?.length) return;
    if (this.run || this.resumePending) return;
    if (this.queueEdit?.chatId === chat.id) return;
    queueMicrotask(() => {
      if (this.closing || chat !== this.current || chat.queueHeld || !chat.queue?.length) return;
      if (this.run || this.resumePending) return;
      if (this.queueEdit?.chatId === chat.id) return;
      void this.drainQueue();
    });
  }

  async drainQueue() {
    if (this.closing || this.draining || this.run || this.resumePending || this.readOnlyRecords) return;
    const chat = this.current;
    if (!chat.queue?.length || chat.queueHeld) return;
    if (this.queueEdit?.chatId === chat.id) return;
    this.draining = true;
    try {
      const item = chat.queue[0];
      chat.queue.shift();
      this.persistQueue(chat);
      this.emit();
      try {
        const prepared = this.prepareQueued(item);
        await this.startTurn(prepared, chat);
      } catch (error) {
        chat.queue.unshift(item);
        chat.queueHeld = true;
        this.persistQueue(chat);
        this.persistChat(chat);
        this.error = error.message;
        this.emit();
      }
    } finally {
      this.draining = false;
    }
  }

  async sendQueuedNow(id) {
    const chat = this.current;
    const index = chat.queue.findIndex((item) => item.id === id);
    if (index === -1) throw new Error('Queued message is unavailable.');
    if (this.queueEdit?.chatId === chat.id) throw new Error('Finish editing the queued message first.');
    if (this.resumePending) throw new Error('Wait for the current operation to finish before sending this message.');
    const item = chat.queue[index];
    const prepared = this.prepareQueued(item);
    if (this.run) {
      if (!this.steerable()) throw new Error('Wait for the current operation to finish before sending this message.');
      chat.queue.splice(index, 1);
      this.persistQueue(chat);
      this.emit();
      try {
        return await this.steerMessage(this.run, prepared, { promoted: true });
      } catch (error) {
        chat.queue.splice(index, 0, item);
        this.persistQueue(chat);
        this.emit();
        throw error;
      }
    }
    chat.queue.splice(index, 1);
    chat.queueHeld = false;
    this.persistQueue(chat);
    this.persistChat(chat);
    this.emit();
    try {
      return await this.startTurn(prepared, chat);
    } catch (error) {
      chat.queue.splice(index, 0, item);
      chat.queueHeld = true;
      this.persistQueue(chat);
      this.persistChat(chat);
      this.emit();
      throw error;
    }
  }

  async steerMessage(run, prepared, { promoted = false } = {}) {
    const inboxID = 'msg_golem_steer_' + randomUUID();
    const item = {
      id: 'steer:' + inboxID,
      kind: 'steer',
      text: prepared.prompt,
      attachments: prepared.names,
      status: 'pending',
      created: Date.now(),
      ...(promoted ? { promoted: true } : {}),
    };
    run.turn.items.push(item);
    run.steers.set(inboxID, item);
    this.emit();
    const userText = [prepared.prompt, prepared.context].filter(Boolean).join('\n\n') || 'See attached image.';
    try {
      await this.adapter.steer(run.chat.session, inboxID, {
        text: userText,
        ...(prepared.files.length ? { files: prepared.files } : {}),
      });
      if (this.run === run && run.turn.items.includes(item)) this.persistItem(run.turn, item);
      return { steered: true };
    } catch (error) {
      run.steers.delete(inboxID);
      const index = run.turn.items.indexOf(item);
      if (index !== -1) {
        run.turn.items.splice(index, 1);
        if (run.chat.turns.includes(run.turn)) this.persistTurn(run.chat, run.turn);
      }
      if (this.run !== run || error.status === 404 || error.status === 409) {
        const queued = this.enqueuePrepared(prepared, run.chat);
        this.emit();
        this.scheduleDrain(run.chat);
        return { queued: true, id: queued.id };
      }
      this.emit();
      throw error;
    }
  }

  async send({ text, attachments = [], model, mode = 'auto' }) {
    if (this.run || this.resumePending) {
      const prepared = this.resolveMessage({ text, attachments, model });
      if (this.run && mode === 'steer' && this.steerable()) return this.steerMessage(this.run, prepared);
      const item = this.enqueuePrepared(prepared, this.current);
      return { queued: true, id: item.id };
    }
    const prepared = this.resolveMessage({ text, attachments, model });
    return this.startTurn(prepared, this.current);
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
    if (this.run || this.resumePending) throw new Error('Stop the current operation first.');
    if (!this.current.session) throw new Error('Send a message before compacting.');
    const { selection } = this.resolveModel(model);
    const run = { kind: 'compaction', chat: this.current, inputID: 'msg_' + randomUUID() };
    const session = run.chat.session;
    this.run = run;
    this.error = undefined;
    this.compaction = { status: 'running', source: 'manual' };
    this.emit();

    try {
      run.events = await this.adapter.connectEvents(
        (event) => this.onCompactionEvent(run, event),
        () => this.finishCompaction(run, 'failed', 'Could not confirm compaction after OpenCode disconnected.'),
      );
      if (this.run !== run) {
        run.events.close();
        return;
      }
      if (await this.adapter.active(session))
        throw new Error('OpenCode is still running this chat. Try again shortly.');
      if (this.run !== run) return;
      await this.adapter.select(session, selection);
      if (this.run !== run) return;
      run.dispatched = true;
      await this.adapter.compact(session, run.inputID);
      if (this.run !== run) return;
      run.accepted = true;
      if (run.result) this.finishCompaction(run, ...run.result);
      else if (run.cancelled) await this.stop();
      else {
        run.timer = setTimeout(() => {
          this.finishCompaction(
            run,
            'failed',
            'OpenCode did not confirm compaction. Try again when the session is idle.',
          );
        }, COMPACTION_TIMEOUT);
        run.timer.unref();
      }
    } catch (error) {
      if (this.run !== run) return;
      this.finishCompaction(run, 'failed');
      if (error.status === 404) throw new Error(MISSING_SESSION);
      throw error;
    }
  }

  onCompactionEvent(run, { type, data, created }) {
    if (this.run !== run || !run.dispatched || run.result || data?.sessionID !== run.chat.session) return;
    if (type === 'session.compaction.started' && data.inputID === run.inputID) {
      run.started = true;
      run.startedAt = created ?? Date.now();
    }
    let result;
    if (type === 'session.compaction.ended' && data.reason === 'manual' && run.started) {
      result = ['completed'];
    } else if (
      (type === 'session.compaction.failed' &&
        data.reason === 'manual' &&
        (data.inputID === run.inputID || run.started)) ||
      type === 'session.execution.failed'
    ) {
      result = ['failed', String(data.error?.message || 'OpenCode could not compact this session.').slice(0, 1500)];
    } else if (type === 'session.execution.interrupted') {
      result = ['stopped'];
    }
    if (!result) return;
    if (run.accepted) this.finishCompaction(run, ...result);
    else run.result = result;
  }

  finishCompaction(run, status, message) {
    if (this.run !== run) return;
    clearTimeout(run.timer);
    run.events?.close();
    this.run = undefined;
    this.compaction = { status, message, source: 'manual' };
    if (status === 'completed') {
      const lastTurn = run.chat.turns.at(-1);
      if (lastTurn) {
        const item = {
          id: 'compaction:' + run.inputID,
          kind: 'compaction',
          status: 'completed',
          source: 'manual',
          created: run.startedAt ?? Date.now(),
          finished: Date.now(),
        };
        lastTurn.items.push(item);
        this.persistItem(lastTurn, item);
      }
    }
    this.emit();
    this.scheduleDrain(run.chat);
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
    if (this.run !== run || !run.dispatched || run.result || !event.data) return;
    const { data, type } = event;
    const session = data.form?.sessionID ?? data.sessionID;
    const root = session === run.chat.session;
    if (type === 'session.created') {
      const parent = data.parentID ?? data.info?.parentID;
      if (session && session !== run.chat.session && (parent === run.chat.session || run.children.has(parent))) {
        this.markChild(run, session);
      }
    }
    if (!root && !run.children.has(session)) {
      if (session) {
        let buffered = run.pending.get(session);
        if (!buffered) {
          buffered = [];
          run.pending.set(session, buffered);
        }
        if (buffered.length < MAX_PENDING_CHILD_EVENTS) buffered.push(event);
        if (!run.resolving.has(session)) {
          run.resolving.add(session);
          void this.adoptSession(run, session).catch(() => {});
        }
      }
      return;
    }
    if (event.id) {
      if (run.seen.has(event.id)) return;
      run.seen.add(event.id);
    }
    if (root && Object.hasOwn(finalStates, type)) {
      this.finish(
        run,
        finalStates[type],
        type === 'session.execution.failed'
          ? String(data.error?.message || 'OpenCode could not complete this turn.').slice(0, 1500)
          : undefined,
      );
      return;
    }
    const items = run.turn.items;
    if (root && (type === 'session.inbox.delivered' || type === 'session.inbox.cancelled')) {
      const inboxID = data.inboxID;
      const item = run.steers.get(inboxID);
      if (item && item.status === 'pending') {
        item.status = type === 'session.inbox.delivered' ? 'delivered' : 'cancelled';
        if (run.accepted) this.persistItem(run.turn, item);
      }
      run.steers.delete(inboxID);
      if (run.accepted) this.emit();
      return;
    }
    if (root && data.reason === 'auto' && type === 'session.compaction.started') {
      this.compaction = { status: 'running', source: 'automatic' };
    } else if (root && data.reason === 'auto' && type === 'session.compaction.ended') {
      this.compaction = { status: 'completed', source: 'automatic' };
      const item = {
        id: 'compaction:' + (event.id ?? randomUUID()),
        kind: 'compaction',
        status: 'completed',
        source: 'automatic',
        created: event.created ?? Date.now(),
      };
      items.push(item);
      if (run.accepted) this.persistItem(run.turn, item);
    } else if (root && data.reason === 'auto' && type === 'session.compaction.failed') {
      this.compaction = undefined;
    } else if (root && ['session.text.delta', 'session.text.ended'].includes(type)) {
      const id = data.assistantMessageID + ':' + data.ordinal;
      let item = items.find((item) => item.id === id);
      if (!item) {
        item = { id, kind: 'text', text: '' };
        items.push(item);
      }
      if (type.endsWith('.ended') && typeof data.text === 'string') item.text = data.text;
      else if (typeof data.delta === 'string') item.text += data.delta;
      if (type === 'session.text.ended' && run.accepted) this.persistItem(run.turn, item);
    } else if (root && type.startsWith('session.reasoning.') && typeof data.assistantMessageID === 'string') {
      const id = 'reasoning:' + data.assistantMessageID + ':' + data.ordinal;
      let item = items.find((item) => item.id === id);
      if (!item) {
        item = { id, kind: 'reasoning', text: '', status: 'running', created: event.created ?? Date.now() };
        items.push(item);
      }
      if (type === 'session.reasoning.ended') {
        if (typeof data.text === 'string') item.text = data.text;
        item.status = 'completed';
        item.finished = event.created ?? Date.now();
        if (run.accepted) this.persistItem(run.turn, item);
      } else if (type === 'session.reasoning.delta' && typeof data.delta === 'string') item.text += data.delta;
    } else if (type.startsWith('session.tool.') && data.id) {
      const id = 'tool:' + session + ':' + data.id;
      let item = items.find((item) => item.id === id);
      if (type === 'session.tool.input.started') {
        if (data.name === 'question') return;
        if (item) {
          if ((!item.name || item.name === 'Tool') && data.name) {
            item.name = data.name;
            if (run.accepted) this.persistItem(run.turn, item);
          }
        } else {
          item = { id, kind: 'tool', name: data.name || 'Tool', status: 'running' };
          items.push(item);
          if (run.accepted) this.persistItem(run.turn, item);
        }
      } else {
        if (!item) return;
        if (type === 'session.tool.called') {
          if (data.input !== undefined) item.input = data.input;
        } else if (type === 'session.tool.input.ended') {
          if (item.input === undefined) item.input = data.text;
        } else if (type === 'session.tool.success') {
          item.status = 'completed';
          item.output = toolOutput(data.content);
        } else if (type === 'session.tool.failed') {
          item.status = 'failed';
          item.error = typeof data.error?.message === 'string' ? data.error.message : 'Tool failed';
          const partial = toolOutput(data.content);
          if (partial) item.output = partial;
        } else return;
        if (run.accepted) this.persistItem(run.turn, item);
      }
    } else if (type === 'permission.asked') {
      const item = {
        id: data.id,
        kind: 'permission',
        session,
        name: data.action,
        resources: data.resources ?? [],
        save: data.save ?? [],
        status: 'pending',
      };
      items.push(item);
      if (run.accepted) this.persistItem(run.turn, item);
    } else if (type === 'form.created') {
      const form = data.form;
      const item = { id: form.id, kind: 'form', session, fields: form.fields, name: form.title, status: 'pending' };
      items.push(item);
      if (run.accepted) this.persistItem(run.turn, item);
    } else if (['permission.replied', 'form.replied', 'form.cancelled'].includes(type)) {
      const item = items.find((item) => item.id === (data.requestID ?? data.id));
      if (item) {
        item.status = type === 'form.cancelled' || data.reply === 'reject' ? 'declined' : 'completed';
        if (run.accepted) this.persistItem(run.turn, item);
      }
    } else return;
    // Deltas are frequent. Renderer updates are coalesced by the window transport.
    if (run.accepted) this.emit();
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
