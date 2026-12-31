import { migrateWorkflows } from './workflowLibrary.mjs';
import { randomUUID } from 'node:crypto';
import { defaultProjectTitle, normalizeWorkspaceRoot, workspaceKey } from '../projects/index.mjs';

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

function migrateV4(db) {
  db.exec(`
    ALTER TABLE chats ADD COLUMN parent_chat_id TEXT REFERENCES chats(id) ON DELETE CASCADE;
    ALTER TABLE chats ADD COLUMN created INTEGER NOT NULL DEFAULT 0;
    UPDATE chats SET created = updated WHERE created = 0;
    CREATE INDEX chats_parent_chat_id ON chats(parent_chat_id);
  `);
}

function migrateV5(db) {
  db.exec(`
    ALTER TABLE chats ADD COLUMN summary TEXT;
    ALTER TABLE chats ADD COLUMN summary_updated INTEGER;
  `);
}

function migrateV6(db) {
  db.exec(`
    ALTER TABLE turns ADD COLUMN images TEXT;
    CREATE TABLE media (
      id TEXT PRIMARY KEY,
      turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      mime TEXT NOT NULL,
      data BLOB NOT NULL
    );
    CREATE INDEX media_turn_id ON media(turn_id);
  `);
}

function migrateV7(db) {
  db.exec("ALTER TABLE chats ADD COLUMN title_source TEXT NOT NULL DEFAULT 'manual'");
}

function migrateV8(db) {
  db.exec('ALTER TABLE chats ADD COLUMN origin TEXT');
}

function migrateV9(db) {
  db.exec(`
    ALTER TABLE chats ADD COLUMN active_provider_thread_id TEXT;
    CREATE TABLE provider_threads (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      instance_id TEXT NOT NULL,
      driver TEXT NOT NULL,
      native_thread_id TEXT,
      selection TEXT,
      permission TEXT,
      status TEXT,
      created INTEGER NOT NULL,
      updated INTEGER NOT NULL
    );
    CREATE INDEX provider_threads_chat_id ON provider_threads(chat_id);
    ALTER TABLE turns ADD COLUMN provider_thread_id TEXT;
  `);
  const insert = db.prepare(
    `INSERT INTO provider_threads (id, chat_id, instance_id, driver, native_thread_id, selection, permission, status, created, updated)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const setActive = db.prepare('UPDATE chats SET active_provider_thread_id = ? WHERE id = ?');
  const rows = db
    .prepare('SELECT id, session, selection, permission, created, updated FROM chats WHERE session IS NOT NULL')
    .all();
  for (const row of rows) {
    const id = randomUUID();
    const created = row.created ?? row.updated ?? Date.now();
    const updated = row.updated ?? row.created ?? Date.now();
    insert.run(
      id,
      row.id,
      'opencode',
      'opencode',
      row.session,
      row.selection ?? null,
      row.permission ?? null,
      'idle',
      created,
      updated,
    );
    setActive.run(id, row.id);
  }
}

function migrateV10(db) {
  db.exec(`
    CREATE TABLE project_browser (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      data TEXT NOT NULL,
      updated INTEGER NOT NULL
    );
  `);
}

function migrateV11(db) {
  db.exec(`
    CREATE TABLE project_layouts (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      data TEXT NOT NULL,
      updated INTEGER NOT NULL
    );
  `);
}

export const MIGRATIONS = [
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
  migrateV4,
  migrateV5,
  migrateV6,
  migrateV7,
  migrateV8,
  migrateV9,
  migrateV10,
  migrateV11,
  `
  CREATE TABLE thread_workflows (
    chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    data TEXT NOT NULL
  );
  `,
  migrateWorkflows,
];
