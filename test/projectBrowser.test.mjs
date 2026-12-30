import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Chat } from '../src/engine/chat/index.mjs';
import { Store } from '../src/engine/storage/index.mjs';
import { BROWSER_MAX_WIDTH, defaultBrowserState } from '../src/shared/browser.js';
import { createProviderHarness } from './helpers/providerHarness.mjs';

const model = { providerID: 'test', id: 'demo' };

function makeHarness() {
  const harness = createProviderHarness({
    models: [{ ...model, variants: ['high'], images: true }],
  });
  return { ...harness, adapter: harness.registry };
}

function seedWorkspace(path, dir) {
  const rootA = resolve(dir, 'alpha');
  const rootB = resolve(dir, 'beta');
  const store = new Store(path);
  const projectA = { id: crypto.randomUUID(), title: 'Alpha', workspaceRoot: rootA, created: 1, updated: 10 };
  const projectB = { id: crypto.randomUUID(), title: 'Beta', workspaceRoot: rootB, created: 1, updated: 20 };
  store.saveProject(projectA);
  store.saveProject(projectB);
  store.saveChat({
    id: 'root-a',
    projectId: projectA.id,
    directory: rootA,
    title: 'Parser work',
    updated: 20,
    created: 20,
    session: 'root-a-session',
    selection: model,
  });
  store.saveChat({
    id: 'root-b',
    projectId: projectA.id,
    directory: rootA,
    title: 'Docs thread',
    updated: 10,
    created: 10,
    session: 'root-b-session',
    selection: model,
  });
  store.saveChat({
    id: 'root-other',
    projectId: projectB.id,
    directory: rootB,
    title: 'Other project thread',
    updated: 30,
    created: 30,
    session: 'root-other-session',
    selection: model,
  });
  store.setCurrent('root-a');
  store.setCurrentProject(projectA.id);
  store.close();
  return { projectA, projectB };
}

test('browser state defaults, updates, validates, and persists per project', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-browser-engine-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { projectA, projectB } = seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  assert.deepEqual(chat.snapshot().workspace.browser, defaultBrowserState());
  chat.updateBrowser({ open: true, url: 'localhost:3000', width: 999 });
  assert.deepEqual(chat.snapshot().workspace.browser, {
    version: 1,
    open: true,
    url: 'http://localhost:3000/',
    width: BROWSER_MAX_WIDTH,
  });
  assert.throws(() => chat.updateBrowser({ url: 'javascript:alert(1)' }), {
    message: 'Unsupported browser address.',
  });
  assert.throws(() => chat.updateBrowser({ url: 42 }), { message: 'Unsupported browser address.' });
  assert.throws(() => chat.updateBrowser({ open: 'yes' }), { message: 'Browser state is unavailable.' });
  assert.throws(() => chat.updateBrowser(null), { message: 'Browser state is unavailable.' });
  chat.updateBrowser({ url: '' });
  assert.equal(chat.snapshot().workspace.browser.url, '');
  chat.close();

  const reopened = new Chat(harness.adapter, path, dir);
  await reopened.init();
  assert.deepEqual(reopened.snapshot().workspace.browser, {
    version: 1,
    open: true,
    url: '',
    width: BROWSER_MAX_WIDTH,
  });
  await reopened.openProject(projectB.id);
  assert.deepEqual(reopened.snapshot().workspace.browser, defaultBrowserState());
  reopened.updateBrowser({ open: true, url: 'https://example.com', width: 520 });
  await reopened.openProject(projectA.id);
  assert.equal(reopened.snapshot().workspace.browser.width, BROWSER_MAX_WIDTH);
  await reopened.openProject(projectB.id);
  assert.deepEqual(reopened.snapshot().workspace.browser, {
    version: 1,
    open: true,
    url: 'https://example.com/',
    width: 520,
  });
  reopened.deleteProject(projectB.id, { force: true });
  const store = new Store(path);
  assert.equal(store.getProjectBrowser(projectB.id), null);
  store.close();
  reopened.close();
});

test('browser updates emit snapshots and read-only mode returns defaults', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-browser-emit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir);
  const harness = makeHarness();
  const published = [];
  const chat = new Chat(harness.adapter, path, dir, (snapshot) => published.push(snapshot));
  await chat.init();
  published.length = 0;
  chat.updateBrowser({ open: true });
  assert.equal(published.at(-1).workspace.browser.open, true);
  chat.readOnlyRecords = true;
  chat.browserStates.clear();
  assert.deepEqual(chat.snapshot().workspace.browser, defaultBrowserState());
  chat.close();
});
