import { WorkflowLibrary } from './workflowLibrary.mjs';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { defaultProjectTitle, normalizeWorkspaceRoot, workspaceKey } from '../projects/index.mjs';
import { decodeAttachments, encodeAttachments, hydrateProject } from './codec.mjs';
import { MIGRATIONS } from './migrations.mjs';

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
      this.library = new WorkflowLibrary(db);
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

  getWorkflow(chatId) {
    const row = this.db.prepare('SELECT version, data FROM thread_workflows WHERE chat_id = ?').get(chatId);
    return row
      ? { ...JSON.parse(row.data), version: row.version }
      : { version: 0, revision: 0, agentic: false, graph: null, run: null };
  }

  workflowSummaries() {
    const rows = this.db
      .prepare(
        "SELECT chat_id, version, json_extract(data, '$.run.phase') AS phase,json_extract(data, '$.run.workflowName') AS name,json_extract(data, '$.draft.runId') AS draftId,json_extract(data, '$.draft.name') AS draftName FROM thread_workflows",
      )
      .all();
    return Object.fromEntries(
      rows.map(({ chat_id: id, phase, version, name, draftId, draftName }) => [
        id,
        { phase, version, name, draftId, draftName },
      ]),
    );
  }

  startWorkflow(chatId, expectedVersion, data, turn, position, media) {
    this.db.exec('BEGIN');
    try {
      if (data.run.workflowId) {
        const def = this.library.get(data.run.projectId, data.run.workflowId);
        if (def.revision !== data.run.workflowRevision) throw Error('Workflow changed. Select it again.');
      }
      this.writeWorkflow(chatId, expectedVersion, data);
      this.writeTurn(chatId, turn, position);
      this.writeMedia(turn.id, media);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  writeWorkflow(chatId, expectedVersion, data) {
    const payload = { ...data };
    delete payload.version;
    const serialized = JSON.stringify(payload);
    const result =
      expectedVersion === 0
        ? this.db.prepare('INSERT OR IGNORE INTO thread_workflows VALUES (?, 1, ?)').run(chatId, serialized)
        : this.db
            .prepare('UPDATE thread_workflows SET version = version + 1, data = ? WHERE chat_id = ? AND version = ?')
            .run(serialized, chatId, expectedVersion);
    if (result.changes !== 1) throw new Error('The workflow changed. Refresh and try again.');
    return { ...payload, version: expectedVersion + 1 };
  }

  listProjects() {
    return this.db
      .prepare(
        'SELECT id, title, workspace_root, created, updated FROM projects WHERE deleted_at IS NULL ORDER BY created DESC, rowid DESC',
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
    if (result.changes > 0) {
      this.deleteProjectBrowser(id);
      this.deleteProjectLayout(id);
    }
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
      this.deleteProjectBrowser(id);
      this.deleteProjectLayout(id);
      this.db.exec('COMMIT');
      return chatIds;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  getProjectBrowser(projectId) {
    const row = this.db.prepare('SELECT data FROM project_browser WHERE project_id = ?').get(projectId);
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.data);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  saveProjectBrowser(projectId, state, now = Date.now()) {
    this.db
      .prepare(
        `INSERT INTO project_browser (project_id, data, updated)
         VALUES (?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET
           data = excluded.data,
           updated = excluded.updated`,
      )
      .run(projectId, JSON.stringify(state), now);
  }

  deleteProjectBrowser(projectId) {
    this.db.prepare('DELETE FROM project_browser WHERE project_id = ?').run(projectId);
  }

  getProjectLayout(projectId) {
    const row = this.db.prepare('SELECT data FROM project_layouts WHERE project_id = ?').get(projectId);
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.data);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  saveProjectLayout(projectId, layout, now = Date.now()) {
    this.db
      .prepare(
        `INSERT INTO project_layouts (project_id, data, updated)
         VALUES (?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET
           data = excluded.data,
           updated = excluded.updated`,
      )
      .run(projectId, JSON.stringify(layout), now);
  }

  deleteProjectLayout(projectId) {
    this.db.prepare('DELETE FROM project_layouts WHERE project_id = ?').run(projectId);
  }

  load() {
    const projects = this.listProjects();
    const projectsById = new Map(projects.map((project) => [project.id, project]));
    const rows = this.db.prepare('SELECT * FROM chats ORDER BY created DESC, rowid DESC').all();
    const items = this.db.prepare('SELECT data FROM items WHERE turn_id = ? ORDER BY position');
    const turns = this.db.prepare('SELECT * FROM turns WHERE chat_id = ? ORDER BY position');
    const queued = this.db.prepare(
      'SELECT id, text, attachments, selection, created FROM queued_messages WHERE chat_id = ? ORDER BY position',
    );
    const providerThreads = this.db.prepare(
      'SELECT * FROM provider_threads WHERE chat_id = ? ORDER BY created ASC, rowid ASC',
    );
    const hydrateProviderThread = (entry) => ({
      id: entry.id,
      chatId: entry.chat_id,
      instanceId: entry.instance_id,
      driver: entry.driver,
      nativeThreadId: entry.native_thread_id ?? null,
      selection: entry.selection ? JSON.parse(entry.selection) : null,
      permission: entry.permission ?? null,
      status: entry.status ?? 'idle',
      created: entry.created,
      updated: entry.updated,
    });
    const hydrateRow = (row) => {
      const project = projectsById.get(row.project_id);
      const record = {
        id: row.id,
        projectId: row.project_id,
        directory: project?.workspaceRoot ?? row.directory,
        title: row.title,
        summary: row.summary ?? '',
        summaryUpdated: row.summary_updated ?? null,
        titleSource: row.title_source ?? 'manual',
        updated: row.updated,
        created: row.created ?? row.updated,
        turns: [],
        queue: [],
        queueHeld: Boolean(row.queue_held),
      };
      if (row.parent_chat_id !== null && row.parent_chat_id !== undefined) {
        record.parentId = row.parent_chat_id;
      }
      if (row.session !== null) record.session = row.session;
      record.providerThreads = providerThreads.all(row.id).map(hydrateProviderThread);
      if (row.active_provider_thread_id !== null && row.active_provider_thread_id !== undefined) {
        record.activeProviderThreadId = row.active_provider_thread_id;
      }
      if (row.origin !== null && row.origin !== undefined) record.origin = row.origin;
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
        if (turn.images !== null && turn.images !== undefined) hydrated.images = JSON.parse(turn.images);
        if (turn.provider_thread_id !== null && turn.provider_thread_id !== undefined) {
          hydrated.providerThreadId = turn.provider_thread_id;
        }
        return hydrated;
      });
      return record;
    };
    const rootRows = rows.filter((row) => row.parent_chat_id == null);
    const agentRows = rows.filter((row) => row.parent_chat_id != null);
    const current = this.db.prepare("SELECT value FROM meta WHERE key = 'current_chat'").get();
    return {
      currentId: current?.value ?? null,
      currentProjectId: this.getMeta('current_project'),
      defaultDirectory: this.getMeta('default_directory'),
      projects,
      records: rootRows.map(hydrateRow),
      agents: agentRows.map(hydrateRow),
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
    const titleSource =
      chat.titleSource === 'initial' || chat.titleSource === 'generated' ? chat.titleSource : 'manual';
    this.db.exec('SAVEPOINT write_chat');
    try {
      this.db
        .prepare(
          `INSERT INTO chats (id, project_id, directory, title, title_source, summary, summary_updated, updated, created, parent_chat_id, session, selection, permission, queue_held, origin, active_provider_thread_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             project_id = excluded.project_id,
             directory = excluded.directory,
             title = excluded.title,
             title_source = excluded.title_source,
             summary = excluded.summary,
             summary_updated = excluded.summary_updated,
             updated = excluded.updated,
             created = excluded.created,
             parent_chat_id = excluded.parent_chat_id,
             session = excluded.session,
             selection = excluded.selection,
             permission = excluded.permission,
             queue_held = excluded.queue_held,
             origin = excluded.origin,
             active_provider_thread_id = excluded.active_provider_thread_id`,
        )
        .run(
          chat.id,
          project.id,
          directory,
          chat.title,
          titleSource,
          typeof chat.summary === 'string' && chat.summary ? chat.summary : null,
          Number.isFinite(chat.summaryUpdated) ? chat.summaryUpdated : null,
          chat.updated,
          chat.created ?? chat.updated ?? Date.now(),
          chat.parentId ?? null,
          chat.session ?? null,
          chat.selection ? JSON.stringify(chat.selection) : null,
          chat.permission ?? null,
          chat.queueHeld ? 1 : 0,
          chat.origin ?? null,
          chat.activeProviderThreadId ?? null,
        );
      if (Array.isArray(chat.providerThreads)) {
        const ids = chat.providerThreads.map((thread) => thread?.id).filter(Boolean);
        if (ids.length) {
          this.db
            .prepare(`DELETE FROM provider_threads WHERE chat_id = ? AND id NOT IN (${ids.map(() => '?').join(', ')})`)
            .run(chat.id, ...ids);
        } else {
          this.db.prepare('DELETE FROM provider_threads WHERE chat_id = ?').run(chat.id);
        }
        const upsert = this.db.prepare(
          `INSERT INTO provider_threads (id, chat_id, instance_id, driver, native_thread_id, selection, permission, status, created, updated)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             chat_id = excluded.chat_id,
             instance_id = excluded.instance_id,
             driver = excluded.driver,
             native_thread_id = excluded.native_thread_id,
             selection = excluded.selection,
             permission = excluded.permission,
             status = excluded.status,
             created = excluded.created,
             updated = excluded.updated`,
        );
        for (const thread of chat.providerThreads) {
          if (!thread?.id) continue;
          const created = thread.created ?? chat.created ?? chat.updated ?? Date.now();
          const updated = thread.updated ?? chat.updated ?? created;
          upsert.run(
            thread.id,
            chat.id,
            thread.instanceId ?? 'opencode',
            thread.driver ?? thread.instanceId ?? 'opencode',
            thread.nativeThreadId ?? null,
            thread.selection ? JSON.stringify(thread.selection) : null,
            thread.permission ?? null,
            thread.status ?? 'idle',
            created,
            updated,
          );
        }
      }
      this.db.exec('RELEASE write_chat');
    } catch (error) {
      this.db.exec('ROLLBACK TO write_chat');
      this.db.exec('RELEASE write_chat');
      throw error;
    }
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

  writeMedia(turnId, media = []) {
    const insert = this.db.prepare(
      `INSERT INTO media (id, turn_id, name, mime, data)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         turn_id = excluded.turn_id,
         name = excluded.name,
         mime = excluded.mime,
         data = excluded.data`,
    );
    for (const entry of media) {
      if (!entry?.id || !entry?.name || !entry?.mime || !entry?.bytes) continue;
      insert.run(entry.id, turnId, entry.name, entry.mime, Buffer.from(entry.bytes));
    }
  }

  saveMedia(turnId, media = []) {
    if (!media.length) return;
    this.db.exec('BEGIN');
    try {
      this.writeMedia(turnId, media);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  loadMedia(id) {
    const row = this.db.prepare('SELECT id, name, mime, data FROM media WHERE id = ?').get(id);
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      mime: row.mime,
      bytes: Uint8Array.from(row.data),
    };
  }

  writeTurn(chatId, turn, position) {
    this.db
      .prepare(
        `INSERT INTO turns (id, chat_id, position, text, attachments, images, status, model, created, finished, error, resume_attempts, provider_thread_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           chat_id = excluded.chat_id,
           position = excluded.position,
           text = excluded.text,
           attachments = excluded.attachments,
           images = excluded.images,
           status = excluded.status,
           model = excluded.model,
           created = excluded.created,
           finished = excluded.finished,
           error = excluded.error,
           resume_attempts = excluded.resume_attempts,
           provider_thread_id = excluded.provider_thread_id`,
      )
      .run(
        turn.id,
        chatId,
        position,
        turn.text ?? '',
        JSON.stringify(turn.attachments ?? []),
        turn.images?.length ? JSON.stringify(turn.images) : null,
        turn.status,
        turn.model ?? null,
        turn.created,
        turn.finished ?? null,
        turn.error ?? null,
        turn.resumeAttempts ?? 0,
        turn.providerThreadId ?? null,
      );
    this.db.prepare('DELETE FROM items WHERE turn_id = ?').run(turn.id);
    (turn.items ?? []).forEach((item, index) => this.writeItem(turn.id, item, index));
  }

  saveTurn(chatId, turn, position, media = []) {
    this.db.exec('BEGIN');
    try {
      this.writeTurn(chatId, turn, position);
      this.writeMedia(turn.id, media);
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
