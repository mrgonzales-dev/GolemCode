import { randomUUID } from 'node:crypto';
import { existsSync, renameSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { Store } from './store.mjs';

export const MAX_FILES = 6;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TEXT_BYTES = 128 * 1024;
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

function blank(directory) {
  return { id: randomUUID(), directory, title: 'New chat', updated: Date.now(), turns: [] };
}

export class Chat {
  constructor(adapter, path, directory, publish = () => {}) {
    this.adapter = adapter;
    this.path = path;
    this.publish = publish;
    this.defaultDirectory = directory;
    this.current = blank(directory);
    this.records = [];
    this.models = [];
    this.connection = 'connecting';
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
      this.records = data.records;
      this.defaultDirectory = data.defaultDirectory ?? this.defaultDirectory;
      this.current = this.records.find((chat) => chat.id === data.currentId) ?? blank(this.defaultDirectory);
      for (const chat of this.records) {
        if (chat.permission) chat.permission = permissionLevel(chat.permission);
        for (const turn of chat.turns) {
          if (turn.status === 'running') {
            turn.status = 'stopped';
            turn.error = 'GolemCode closed before this turn finished.';
          }
          for (const item of turn.items) {
            if (item.status === 'pending' || item.status === 'running') item.status = 'stopped';
          }
        }
      }
      this.storageFailure = undefined;
    } catch {
      this.store?.close();
      this.store = undefined;
      this.storageError = 'Chat records could not be opened. The original file was preserved.';
      this.readOnlyRecords = true;
    }
    this.emit();
  }

  snapshot() {
    // Electron serializes the snapshot on IPC delivery; main never mutates the returned view.
    return {
      current: this.current,
      models: this.models,
      version: this.version,
      permissions: PERMISSION_LEVELS,
      connection: this.connection,
      error: this.error,
      storageError: this.storageError,
      storageRecoverable: Boolean(this.readOnlyRecords),
      busy: Boolean(this.run),
      history: this.records.map(({ id, title, updated, directory }) => ({ id, title, updated, directory })),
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
    this.records = [];
    this.current = blank(this.defaultDirectory);
    this.readOnlyRecords = false;
    this.storageError = undefined;
    this.storageFailure = undefined;
    this.persist((store) => store.setDefaultDirectory(this.defaultDirectory));
    this.emit();
  }

  close() {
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
  }

  open(id, directory) {
    if (this.run) throw new Error('Stop the running turn before changing chats.');
    let chat;
    if (id) {
      chat = this.records.find((record) => record.id === id);
    } else {
      const workspace = directory || this.current.directory || this.defaultDirectory;
      chat = blank(workspace);
      this.defaultDirectory = workspace;
      this.persist((store) => store.setDefaultDirectory(workspace));
    }
    if (!chat) throw new Error('Chat is unavailable.');
    const changed = chat.directory !== this.current.directory;
    this.current = chat;
    this.persist((store) => store.setCurrent(chat.id));
    if (changed || this.connection === 'offline') {
      this.models = [];
      void this.refresh();
    } else this.emit();
  }

  remove(id) {
    if (this.run && id === this.current.id) throw new Error('Stop the running turn before deleting this chat.');
    const index = this.records.findIndex((record) => record.id === id);
    if (index === -1) throw new Error('Chat is unavailable.');
    const wasCurrent = this.records[index].id === this.current.id;
    this.records.splice(index, 1);
    this.persist((store) => store.deleteChat(id));
    if (wasCurrent) {
      if (this.records.length) this.open(this.records[0].id);
      else {
        this.current = blank(this.defaultDirectory);
        this.persist((store) => store.setCurrent(this.current.id));
        this.emit();
      }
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

  pick(selection) {
    if (this.run) throw new Error('Stop the running turn before changing models.');
    const model = this.models.find((entry) => sameModel(entry, selection));
    if (!model) throw new Error('Choose an available model.');
    if (selection.variant && !model.variants.includes(selection.variant))
      throw new Error('This effort is unavailable.');
    this.current.selection = {
      providerID: model.providerID,
      id: model.id,
      ...(selection.variant ? { variant: selection.variant } : {}),
    };
    this.persistChat();
    this.emit();
  }

  async setPermission(level) {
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

  async send({ text, attachments = [], model }) {
    if (this.run) throw new Error('A turn is already running.');
    const entry = this.models.find((candidate) => sameModel(candidate, model));
    if (!entry) throw new Error('Choose an available model.');
    if (model.variant && !entry.variants.includes(model.variant)) throw new Error('This effort is unavailable.');
    const selection = {
      providerID: entry.providerID,
      id: entry.id,
      ...(model.variant ? { variant: model.variant } : {}),
    };
    const prompt = String(text ?? '').trim();
    if (prompt.length > 64_000) throw new Error('Keep the message under 64,000 characters.');
    const { files, names, context } = prepareAttachments(attachments, entry.images);
    if (!prompt && !names.length) throw new Error('Enter a message or attach a file.');
    const chat = this.current;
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
      chat,
      turn,
      seen: new Set(),
      children: new Set(),
      pending: new Map(),
      resolving: new Set(),
      parents: new Map(),
      dispatched: false,
      accepted: false,
    };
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
    } catch (error) {
      run.events?.close();
      if (this.run === run) this.run = undefined;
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
    for (const item of run.turn.items) {
      if (item.status === 'pending' || item.status === 'running') {
        item.status =
          status === 'completed' && (item.kind === 'tool' || item.kind === 'reasoning') ? 'completed' : 'stopped';
      }
      if (item.kind === 'reasoning' && item.finished === undefined) item.finished = run.turn.finished;
    }
    this.run = undefined;
    this.persistChat(run.chat);
    this.persistTurn(run.chat, run.turn);
    this.emit();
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
    if (root && ['session.text.delta', 'session.text.ended'].includes(type)) {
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
    const run = this.run;
    if (!run) return;
    run.cancelled = true;
    if (!run.dispatched || !run.accepted) return;
    if (run.stopping) return;
    run.stopping = true;
    try {
      await this.adapter.stop(run.chat.session);
    } catch {
      /* Finish locally even if the server cannot be interrupted. */
    }
    this.finish(run, 'stopped');
  }

  async reply({ id, decision, answer }) {
    const run = this.run;
    const item = run?.turn.items.find((item) => item.id === id && item.status === 'pending');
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
