import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { MIGRATIONS } from '../src/engine/storage/migrations.mjs';
import { Store } from '../src/engine/storage/index.mjs';

async function tempDb(t) {
  const dir = await mkdtemp(join(tmpdir(), 'golem-layouts-'));
  const path = join(dir, 'chats.db');
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, path };
}

const sampleLayout = {
  version: 1,
  activeTabId: 't1',
  tabs: [
    {
      id: 't1',
      title: '',
      focusedPaneId: 'p1',
      layout: { type: 'pane', id: 'p1', threadId: null },
    },
  ],
};

test('store persists, replaces, deletes, and resets project layouts', async (t) => {
  const { dir, path } = await tempDb(t);
  const store = new Store(path);
  assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, MIGRATIONS.length);
  assert.equal(MIGRATIONS.length, 11);
  const project = {
    id: randomUUID(),
    title: 'Alpha',
    workspaceRoot: join(dir, 'alpha'),
    created: 1,
    updated: 2,
  };
  store.saveProject(project);
  assert.equal(store.getProjectLayout(project.id), null);
  store.saveProjectLayout(project.id, sampleLayout, 123);
  assert.deepEqual(store.getProjectLayout(project.id), sampleLayout);
  assert.equal(
    store.db.prepare('SELECT updated FROM project_layouts WHERE project_id = ?').get(project.id).updated,
    123,
  );
  const next = { ...sampleLayout, activeTabId: 't2' };
  store.saveProjectLayout(project.id, next, 456);
  assert.deepEqual(store.getProjectLayout(project.id), next);
  assert.equal(
    store.db.prepare('SELECT updated FROM project_layouts WHERE project_id = ?').get(project.id).updated,
    456,
  );
  store.db.prepare('UPDATE project_layouts SET data = ? WHERE project_id = ?').run('{bad', project.id);
  assert.equal(store.getProjectLayout(project.id), null);
  store.db.prepare('UPDATE project_layouts SET data = ? WHERE project_id = ?').run('[]', project.id);
  assert.equal(store.getProjectLayout(project.id), null);
  store.saveProjectLayout(project.id, sampleLayout);
  assert.equal(
    typeof store.db.prepare('SELECT updated FROM project_layouts WHERE project_id = ?').get(project.id).updated,
    'number',
  );
  store.deleteProject(project.id, 500);
  assert.equal(store.getProjectLayout(project.id), null);
  assert.throws(() => store.saveProjectLayout('missing-project', sampleLayout));
  store.close();
});

test('deleteProjectWithChats removes the project layout row', async (t) => {
  const { dir, path } = await tempDb(t);
  const store = new Store(path);
  const project = { id: randomUUID(), title: 'Beta', workspaceRoot: join(dir, 'beta'), created: 1, updated: 2 };
  store.saveProject(project);
  store.saveChat({ id: 'chat-1', projectId: project.id, directory: project.workspaceRoot, title: 'Chat', updated: 3 });
  store.saveProjectLayout(project.id, sampleLayout, 50);
  assert.deepEqual(store.getProjectLayout(project.id), sampleLayout);
  assert.deepEqual(store.deleteProjectWithChats(project.id, 60), ['chat-1']);
  assert.equal(store.getProjectLayout(project.id), null);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM project_layouts').get().count, 0);
  store.close();
});

test('v9 database migrates to current schema and keeps projects and chats', async (t) => {
  const { dir, path } = await tempDb(t);
  const raw = new DatabaseSync(path);
  raw.exec('PRAGMA foreign_keys = ON');
  for (const step of MIGRATIONS.slice(0, 9)) {
    if (typeof step === 'function') step(raw);
    else raw.exec(step);
  }
  raw.exec('PRAGMA user_version = 9');
  const project = { id: randomUUID(), title: 'Legacy', workspaceRoot: join(dir, 'legacy'), created: 1, updated: 2 };
  raw
    .prepare('INSERT INTO projects (id, title, workspace_root, created, updated) VALUES (?, ?, ?, ?, ?)')
    .run(project.id, project.title, project.workspaceRoot, project.created, project.updated);
  raw
    .prepare('INSERT INTO chats (id, project_id, directory, title, updated) VALUES (?, ?, ?, ?, ?)')
    .run('legacy-chat', project.id, project.workspaceRoot, 'Old', 5);
  raw.close();

  const store = new Store(path);
  assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, MIGRATIONS.length);
  assert.equal(store.getProject(project.id).id, project.id);
  assert.equal(store.load().records[0].id, 'legacy-chat');
  assert.equal(store.getProjectLayout(project.id), null);
  store.saveProjectLayout(project.id, sampleLayout, 10);
  assert.deepEqual(store.getProjectLayout(project.id), sampleLayout);
  store.close();
});

test('v10 database migrates to current schema and preserves browser state', async (t) => {
  const { dir, path } = await tempDb(t);
  const raw = new DatabaseSync(path);
  raw.exec('PRAGMA foreign_keys = ON');
  for (const step of MIGRATIONS.slice(0, 10)) {
    if (typeof step === 'function') step(raw);
    else raw.exec(step);
  }
  raw.exec('PRAGMA user_version = 10');
  const project = { id: randomUUID(), title: 'Browser', workspaceRoot: join(dir, 'browser'), created: 1, updated: 2 };
  raw
    .prepare('INSERT INTO projects (id, title, workspace_root, created, updated) VALUES (?, ?, ?, ?, ?)')
    .run(project.id, project.title, project.workspaceRoot, project.created, project.updated);
  const browser = { version: 1, open: true, url: 'https://example.com/', width: 480 };
  raw
    .prepare('INSERT INTO project_browser (project_id, data, updated) VALUES (?, ?, ?)')
    .run(project.id, JSON.stringify(browser), 3);
  raw.close();

  const store = new Store(path);
  assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, MIGRATIONS.length);
  assert.deepEqual(store.getProjectBrowser(project.id), browser);
  assert.equal(store.getProjectLayout(project.id), null);
  store.saveProjectLayout(project.id, sampleLayout, 20);
  assert.deepEqual(store.getProjectLayout(project.id), sampleLayout);
  store.close();
});
