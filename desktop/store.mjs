import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = [
  `
  CREATE TABLE meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE chats (
    id TEXT PRIMARY KEY,
    directory TEXT NOT NULL,
    title TEXT NOT NULL,
    updated INTEGER NOT NULL,
    session TEXT,
    selection TEXT,
    permission TEXT
  );
  CREATE TABLE turns (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    text TEXT NOT NULL,
    attachments TEXT NOT NULL,
    status TEXT NOT NULL,
    model TEXT,
    created INTEGER NOT NULL,
    finished INTEGER,
    error TEXT
  );
  CREATE INDEX turns_chat_position ON turns(chat_id, position);
  CREATE TABLE items (
    turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    position INTEGER NOT NULL,
    kind TEXT NOT NULL,
    status TEXT,
    text TEXT,
    data TEXT NOT NULL,
    PRIMARY KEY (turn_id, id)
  );
  CREATE INDEX items_turn_position ON items(turn_id, position);
  `,
  `
  ALTER TABLE chats ADD COLUMN queue_held INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE queued_messages (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    text TEXT NOT NULL,
    attachments TEXT NOT NULL,
    selection TEXT NOT NULL,
    created INTEGER NOT NULL
  );
  CREATE INDEX queued_messages_chat_position ON queued_messages(chat_id, position);
  `,
];

const encodeAttachments = (attachments = []) =>
  JSON.stringify(attachments.map(({ name, bytes }) => ({ name, data: Buffer.from(bytes).toString('base64') })));

const decodeAttachments = (text) =>
  JSON.parse(text).map(({ name, data }) => ({ name, bytes: new Uint8Array(Buffer.from(data, 'base64')) }));

export class Store {
  constructor(path) {
    this.path = path;
    mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    this.db = db;
    try {
      db.exec('PRAGMA foreign_keys = ON');
      db.exec('PRAGMA journal_mode = WAL');
      db.exec('PRAGMA synchronous = NORMAL');
      db.exec('PRAGMA busy_timeout = 5000');
      try {
        chmodSync(path, 0o600);
      } catch {
        /* File mode is best effort on filesystems that do not support it. */
      }
      this.migrate();
    } catch (error) {
      db.close();
      this.db = undefined;
      throw error;
    }
  }

  migrate() {
    const version = this.db.prepare('PRAGMA user_version').get().user_version;
    for (let next = version; next < MIGRATIONS.length; next += 1) {
      this.db.exec('BEGIN');
      try {
        this.db.exec(MIGRATIONS[next]);
        this.db.exec('PRAGMA user_version = ' + (next + 1));
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    }
  }

  load() {
    const rows = this.db.prepare('SELECT * FROM chats ORDER BY updated DESC, rowid DESC').all();
    const items = this.db.prepare('SELECT data FROM items WHERE turn_id = ? ORDER BY position');
    const turns = this.db.prepare('SELECT * FROM turns WHERE chat_id = ? ORDER BY position');
    const queued = this.db.prepare(
      'SELECT id, text, attachments, selection, created FROM queued_messages WHERE chat_id = ? ORDER BY position',
    );
    const records = rows.map((row) => {
      const record = {
        id: row.id,
        directory: row.directory,
        title: row.title,
        updated: row.updated,
        turns: [],
        queue: [],
        queueHeld: Boolean(row.queue_held),
      };
      if (row.session !== null) record.session = row.session;
      if (row.selection !== null) record.selection = JSON.parse(row.selection);
      if (row.permission !== null) record.permission = row.permission;
      record.queue = queued.all(row.id).map((entry) => ({
        id: entry.id,
        text: entry.text,
        attachments: decodeAttachments(entry.attachments),
        selection: JSON.parse(entry.selection),
        created: entry.created,
      }));
      record.turns = turns.all(row.id).map((turn) => {
        const hydrated = {
          id: turn.id,
          text: turn.text,
          attachments: JSON.parse(turn.attachments),
          status: turn.status,
          created: turn.created,
          items: items.all(turn.id).map((item) => JSON.parse(item.data)),
        };
        if (turn.model !== null) hydrated.model = turn.model;
        if (turn.finished !== null) hydrated.finished = turn.finished;
        if (turn.error !== null) hydrated.error = turn.error;
        return hydrated;
      });
      return record;
    });
    const current = this.db.prepare("SELECT value FROM meta WHERE key = 'current_chat'").get();
    return {
      currentId: current?.value ?? null,
      defaultDirectory: this.getMeta('default_directory'),
      records,
    };
  }

  writeItem(turnId, item, position) {
    const clean = { ...item };
    delete clean.replying;
    const text =
      (item.kind === 'text' || item.kind === 'reasoning') && typeof item.text === 'string' ? item.text : null;
    this.db
      .prepare(
        `INSERT INTO items (turn_id, id, position, kind, status, text, data)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(turn_id, id) DO UPDATE SET
           position = excluded.position,
           kind = excluded.kind,
           status = excluded.status,
           text = excluded.text,
           data = excluded.data`,
      )
      .run(turnId, item.id, position, item.kind, item.status ?? null, text, JSON.stringify(clean));
  }

  saveItem(turnId, item, position) {
    this.writeItem(turnId, item, position);
  }

  writeChat(chat) {
    this.db
      .prepare(
        `INSERT INTO chats (id, directory, title, updated, session, selection, permission, queue_held)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           directory = excluded.directory,
           title = excluded.title,
           updated = excluded.updated,
           session = excluded.session,
           selection = excluded.selection,
           permission = excluded.permission,
           queue_held = excluded.queue_held`,
      )
      .run(
        chat.id,
        chat.directory,
        chat.title,
        chat.updated,
        chat.session ?? null,
        chat.selection ? JSON.stringify(chat.selection) : null,
        chat.permission ?? null,
        chat.queueHeld ? 1 : 0,
      );
  }

  saveChat(chat) {
    this.writeChat(chat);
  }

  saveQueue(chat) {
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM queued_messages WHERE chat_id = ?').run(chat.id);
      const insert = this.db.prepare(
        `INSERT INTO queued_messages (id, chat_id, position, text, attachments, selection, created)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      (chat.queue ?? []).forEach((item, index) => {
        insert.run(
          item.id,
          chat.id,
          index,
          item.text,
          encodeAttachments(item.attachments),
          JSON.stringify(item.selection),
          item.created,
        );
      });
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  deleteChat(id) {
    this.db.prepare('DELETE FROM chats WHERE id = ?').run(id);
  }

  getMeta(key) {
    return this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null;
  }

  writeMeta(key, value) {
    this.db
      .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, String(value));
  }

  setCurrent(id) {
    if (id == null) this.db.prepare("DELETE FROM meta WHERE key = 'current_chat'").run();
    else this.writeMeta('current_chat', String(id));
  }

  setDefaultDirectory(directory) {
    if (directory == null) this.db.prepare("DELETE FROM meta WHERE key = 'default_directory'").run();
    else this.writeMeta('default_directory', String(directory));
  }

  writeTurn(chatId, turn, position) {
    this.db
      .prepare(
        `INSERT INTO turns (id, chat_id, position, text, attachments, status, model, created, finished, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           chat_id = excluded.chat_id,
           position = excluded.position,
           text = excluded.text,
           attachments = excluded.attachments,
           status = excluded.status,
           model = excluded.model,
           created = excluded.created,
           finished = excluded.finished,
           error = excluded.error`,
      )
      .run(
        turn.id,
        chatId,
        position,
        turn.text ?? '',
        JSON.stringify(turn.attachments ?? []),
        turn.status,
        turn.model ?? null,
        turn.created,
        turn.finished ?? null,
        turn.error ?? null,
      );
    this.db.prepare('DELETE FROM items WHERE turn_id = ?').run(turn.id);
    (turn.items ?? []).forEach((item, index) => this.writeItem(turn.id, item, index));
  }

  saveTurn(chatId, turn, position) {
    this.db.exec('BEGIN');
    try {
      this.writeTurn(chatId, turn, position);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  importLegacy(jsonPath) {
    if (!existsSync(jsonPath)) return false;
    if (this.getMeta('legacy_imported') === '1') return false;
    if (this.db.prepare('SELECT COUNT(*) AS count FROM chats').get().count > 0) return false;
    const data = JSON.parse(readFileSync(jsonPath, 'utf8'));
    if (!Array.isArray(data?.records)) throw new Error('Chat records file is not valid.');
    this.db.exec('BEGIN');
    try {
      for (const chat of data.records) {
        this.writeChat(chat);
        (chat.turns ?? []).forEach((turn, index) => this.writeTurn(chat.id, turn, index));
      }
      this.setCurrent(typeof data.current === 'string' ? data.current : null);
      this.writeMeta('legacy_imported', '1');
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    try {
      renameSync(jsonPath, jsonPath + '.imported');
    } catch {
      /* The metadata flag prevents a second import if the file cannot be renamed. */
    }
    return true;
  }

  close() {
    if (!this.db) return;
    this.db.close();
    this.db = undefined;
  }
}
