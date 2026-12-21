import { chmodSync, mkdirSync } from 'node:fs';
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
];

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
    const records = rows.map((row) => {
      const record = { id: row.id, directory: row.directory, title: row.title, updated: row.updated, turns: [] };
      if (row.session !== null) record.session = row.session;
      if (row.selection !== null) record.selection = JSON.parse(row.selection);
      if (row.permission !== null) record.permission = row.permission;
      return record;
    });
    const current = this.db.prepare("SELECT value FROM meta WHERE key = 'current_chat'").get();
    return { currentId: current?.value ?? null, records };
  }

  saveChat(chat) {
    this.db
      .prepare(
        `INSERT INTO chats (id, directory, title, updated, session, selection, permission)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           directory = excluded.directory,
           title = excluded.title,
           updated = excluded.updated,
           session = excluded.session,
           selection = excluded.selection,
           permission = excluded.permission`,
      )
      .run(
        chat.id,
        chat.directory,
        chat.title,
        chat.updated,
        chat.session ?? null,
        chat.selection ? JSON.stringify(chat.selection) : null,
        chat.permission ?? null,
      );
  }

  deleteChat(id) {
    this.db.prepare('DELETE FROM chats WHERE id = ?').run(id);
  }

  setCurrent(id) {
    if (id == null) this.db.prepare("DELETE FROM meta WHERE key = 'current_chat'").run();
    else
      this.db
        .prepare(
          "INSERT INTO meta (key, value) VALUES ('current_chat', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        )
        .run(String(id));
  }

  close() {
    if (!this.db) return;
    this.db.close();
    this.db = undefined;
  }
}
