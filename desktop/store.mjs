import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { defaultProjectTitle, normalizeWorkspaceRoot, workspaceKey } from './projects.mjs';

function migrateV3(db) {
  db.exec(`
    CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      workspace_root TEXT NOT NULL,
      created INTEGER NOT NULL,
      updated INTEGER NOT NULL,
      deleted_at INTEGER
    );
    CREATE UNIQUE INDEX projects_active_root ON projects(workspace_root) WHERE deleted_at IS NULL;
    ALTER TABLE chats ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE CASCADE;
    CREATE INDEX chats_project_id ON chats(project_id);
    ALTER TABLE turns ADD COLUMN resume_attempts INTEGER NOT NULL DEFAULT 0;
  `);
  const now = Date.now();
  const insertProject = db.prepare(
    'INSERT INTO projects (id, title, workspace_root, created, updated) VALUES (?, ?, ?, ?, ?)',
  );
  const projectsByRoot = new Map();
  const chatRows = db.prepare('SELECT id, directory FROM chats ORDER BY rowid').all();
  const linkChat = db.prepare('UPDATE chats SET project_id = ?, directory = ? WHERE id = ?');
  for (const row of chatRows) {
    let root;
    try {
      root = normalizeWorkspaceRoot(row.directory);
    } catch {
      root = String(row.directory ?? '').trim() || '/';
    }
    const key = workspaceKey(root);
    let projectId = projectsByRoot.get(key);
    if (!projectId) {
      projectId = randomUUID();
      insertProject.run(projectId, defaultProjectTitle(root), root, now, now);
      projectsByRoot.set(key, projectId);
    }
    linkChat.run(projectId, root, row.id);
  }
  if (chatRows.length === 0) {
    const legacy = db.prepare("SELECT value FROM meta WHERE key = 'default_directory'").get()?.value;
    if (legacy && String(legacy).trim()) {
      let root;
      try {
        root = normalizeWorkspaceRoot(legacy);
      } catch {
        root = String(legacy).trim();
      }
      const projectId = randomUUID();
      insertProject.run(projectId, defaultProjectTitle(root), root, now, now);
      projectsByRoot.set(workspaceKey(root), projectId);
      db.prepare(
        "INSERT INTO meta (key, value) VALUES ('current_project', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(projectId);
    }
  }
  const currentChat = db.prepare("SELECT value FROM meta WHERE key = 'current_chat'").get()?.value;
  let currentProjectId;
  if (currentChat) {
    currentProjectId = db.prepare('SELECT project_id FROM chats WHERE id = ?').get(currentChat)?.project_id;
  }
  if (!currentProjectId) {
    currentProjectId = db
      .prepare('SELECT id FROM projects WHERE deleted_at IS NULL ORDER BY created ASC, rowid ASC LIMIT 1')
      .get()?.id;
  }
  if (currentProjectId) {
    db.prepare(
      "INSERT INTO meta (key, value) VALUES ('current_project', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(currentProjectId);
  }
  db.prepare("DELETE FROM meta WHERE key = 'default_directory'").run();
}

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
  migrateV3,
];

const encodeAttachments = (attachments = []) =>
  JSON.stringify(attachments.map(({ name, bytes }) => ({ name, data: Buffer.from(bytes).toString('base64') })));

const decodeAttachments = (text) =>
  JSON.parse(text).map(({ name, data }) => ({ name, bytes: new Uint8Array(Buffer.from(data, 'base64')) }));

const hydrateProject = (row) => ({
  id: row.id,
  title: row.title,
  workspaceRoot: row.workspace_root,
  created: row.created,
  updated: row.updated,
});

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
        const migration = MIGRATIONS[next];
        if (typeof migration === 'function') migration(this.db);
        else this.db.exec(migration);
        this.db.exec('PRAGMA user_version = ' + (next + 1));
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    }
  }

  listProjects() {
    return this.db
      .prepare(
        'SELECT id, title, workspace_root, created, updated FROM projects WHERE deleted_at IS NULL ORDER BY updated DESC, rowid DESC',
      )
      .all()
      .map(hydrateProject);
  }

  getProject(id) {
    const row = this.db
      .prepare('SELECT id, title, workspace_root, created, updated FROM projects WHERE id = ? AND deleted_at IS NULL')
      .get(id);
    return row ? hydrateProject(row) : undefined;
  }

  saveProject(project) {
    if (!project?.id || !project.title || !project.workspaceRoot) {
      throw new Error('Project requires an id, title, and folder.');
    }
    this.db
      .prepare(
        `INSERT INTO projects (id, title, workspace_root, created, updated)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           workspace_root = excluded.workspace_root,
           updated = excluded.updated`,
      )
      .run(project.id, project.title, project.workspaceRoot, project.created, project.updated);
  }

  deleteProject(id, now = Date.now()) {
    const result = this.db
      .prepare('UPDATE projects SET deleted_at = ?, updated = ? WHERE id = ? AND deleted_at IS NULL')
      .run(now, now, id);
    return result.changes > 0;
  }

  deleteProjectWithChats(id, now = Date.now()) {
    this.db.exec('BEGIN');
    try {
      const chatIds = this.db
        .prepare('SELECT id FROM chats WHERE project_id = ?')
        .all(id)
        .map((row) => row.id);
      for (const chatId of chatIds) this.deleteChat(chatId);
      this.db
        .prepare('UPDATE projects SET deleted_at = ?, updated = ? WHERE id = ? AND deleted_at IS NULL')
        .run(now, now, id);
      this.db.exec('COMMIT');
      return chatIds;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  load() {
    const projects = this.listProjects();
    const projectsById = new Map(projects.map((project) => [project.id, project]));
    const rows = this.db.prepare('SELECT * FROM chats ORDER BY updated DESC, rowid DESC').all();
    const items = this.db.prepare('SELECT data FROM items WHERE turn_id = ? ORDER BY position');
    const turns = this.db.prepare('SELECT * FROM turns WHERE chat_id = ? ORDER BY position');
    const queued = this.db.prepare(
      'SELECT id, text, attachments, selection, created FROM queued_messages WHERE chat_id = ? ORDER BY position',
    );
    const records = rows.map((row) => {
      const project = projectsById.get(row.project_id);
      const record = {
        id: row.id,
        projectId: row.project_id,
        directory: project?.workspaceRoot ?? row.directory,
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
          resumeAttempts: turn.resume_attempts,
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
      currentProjectId: this.getMeta('current_project'),
      defaultDirectory: this.getMeta('default_directory'),
      projects,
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
    if (!chat.projectId) throw new Error('Chat requires a project.');
    const project = this.getProject(chat.projectId);
    if (!project) throw new Error('Chat requires a project.');
    const directory = project.workspaceRoot;
    this.db
      .prepare(
        `INSERT INTO chats (id, project_id, directory, title, updated, session, selection, permission, queue_held)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           project_id = excluded.project_id,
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
        project.id,
        directory,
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

  setCurrentProject(id) {
    if (id == null) this.db.prepare("DELETE FROM meta WHERE key = 'current_project'").run();
    else this.writeMeta('current_project', String(id));
  }

  writeTurn(chatId, turn, position) {
    this.db
      .prepare(
        `INSERT INTO turns (id, chat_id, position, text, attachments, status, model, created, finished, error, resume_attempts)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           chat_id = excluded.chat_id,
           position = excluded.position,
           text = excluded.text,
           attachments = excluded.attachments,
           status = excluded.status,
           model = excluded.model,
           created = excluded.created,
           finished = excluded.finished,
           error = excluded.error,
           resume_attempts = excluded.resume_attempts`,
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
        turn.resumeAttempts ?? 0,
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
      const projectByRoot = new Map();
      const findProject = this.db.prepare('SELECT id FROM projects WHERE workspace_root = ? AND deleted_at IS NULL');
      const insertProject = this.db.prepare(
        'INSERT INTO projects (id, title, workspace_root, created, updated) VALUES (?, ?, ?, ?, ?)',
      );
      const ensureProject = (directory) => {
        let root;
        try {
          root = normalizeWorkspaceRoot(directory);
        } catch {
          root = String(directory ?? '').trim() || '/';
        }
        const key = workspaceKey(root);
        const existing = projectByRoot.get(key) ?? findProject.get(root)?.id;
        if (existing) {
          projectByRoot.set(key, existing);
          return { projectId: existing, root };
        }
        const projectId = randomUUID();
        const now = Date.now();
        insertProject.run(projectId, defaultProjectTitle(root), root, now, now);
        projectByRoot.set(key, projectId);
        return { projectId, root };
      };
      for (const chat of data.records) {
        const { projectId, root } = ensureProject(chat.directory);
        const normalized = { ...chat, projectId, directory: root };
        this.writeChat(normalized);
        (chat.turns ?? []).forEach((turn, index) => this.writeTurn(normalized.id, turn, index));
      }
      const current = typeof data.current === 'string' ? data.current : null;
      this.setCurrent(current);
      let currentProjectId = current
        ? this.db.prepare('SELECT project_id FROM chats WHERE id = ?').get(current)?.project_id
        : undefined;
      if (!currentProjectId) {
        currentProjectId = this.db
          .prepare('SELECT id FROM projects WHERE deleted_at IS NULL ORDER BY created ASC, rowid ASC LIMIT 1')
          .get()?.id;
      }
      if (currentProjectId) this.setCurrentProject(currentProjectId);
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
