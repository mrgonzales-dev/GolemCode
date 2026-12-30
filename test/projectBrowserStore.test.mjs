import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { MIGRATIONS } from '../src/engine/storage/migrations.mjs';
import { Store } from '../src/engine/storage/index.mjs';

test('store persists, replaces, deletes, and resets project browser state', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-browser-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const store = new Store(path);
  assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, MIGRATIONS.length);
  assert.equal(MIGRATIONS.length, 11);
  const project = {
    id: crypto.randomUUID(),
    title: 'Alpha',
    workspaceRoot: join(dir, 'alpha'),
    created: 1,
    updated: 2,
  };
  store.saveProject(project);
  const state = { version: 1, open: true, url: 'https://example.com/', width: 480 };
  assert.equal(store.getProjectBrowser(project.id), null);
  store.saveProjectBrowser(project.id, state, 123);
  assert.deepEqual(store.getProjectBrowser(project.id), state);
  const next = { ...state, open: false, url: 'http://localhost:3000/' };
  store.saveProjectBrowser(project.id, next, 456);
  assert.deepEqual(store.getProjectBrowser(project.id), next);
  store.db.prepare('UPDATE project_browser SET data = ? WHERE project_id = ?').run('{bad', project.id);
  assert.equal(store.getProjectBrowser(project.id), null);
  store.saveProjectBrowser(project.id, state);
  store.deleteProject(project.id, 500);
  assert.equal(store.getProjectBrowser(project.id), null);
  store.close();
});

test('v9 database migrates to v11 and deleteProjectWithChats removes browser rows', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-browser-migrate-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const raw = new DatabaseSync(path);
  raw.exec('PRAGMA foreign_keys = ON');
  for (const step of MIGRATIONS.slice(0, 9)) {
    if (typeof step === 'function') step(raw);
    else raw.exec(step);
  }
  raw.exec('PRAGMA user_version = 9');
  const project = {
    id: crypto.randomUUID(),
    title: 'Alpha',
    workspaceRoot: join(dir, 'alpha'),
    created: 1,
    updated: 2,
  };
  raw
    .prepare('INSERT INTO projects (id, title, workspace_root, created, updated) VALUES (?, ?, ?, ?, ?)')
    .run(project.id, project.title, project.workspaceRoot, project.created, project.updated);
  raw.close();
  const store = new Store(path);
  assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, 11);
  assert.deepEqual(store.getProject(project.id).id, project.id);
  assert.equal(store.getProjectBrowser(project.id), null);
  store.saveProjectBrowser(project.id, { version: 1, open: true, url: 'https://example.com/', width: 420 });
  store.deleteProjectWithChats(project.id);
  assert.equal(store.getProjectBrowser(project.id), null);
  assert.throws(() => store.saveProjectBrowser('missing-project', { version: 1, open: false, url: '', width: 420 }));
  store.close();
});
