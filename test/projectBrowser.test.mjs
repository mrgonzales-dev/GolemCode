import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Chat } from '../src/engine/chat/index.mjs';
import { Store } from '../src/engine/storage/index.mjs';
import { BROWSER_MAX_TABS, BROWSER_MAX_WIDTH, defaultBrowserState } from '../src/shared/browser.js';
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

test('browser state v2 defaults, updates, tab lifecycle, and caps', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-browser-engine-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();

  // default snapshot (project has no stored browser row)
  assert.deepEqual(chat.snapshot().workspace.browser, defaultBrowserState());

  // open/width updates only
  chat.updateBrowser({ open: true, width: 999 });
  assert.equal(chat.snapshot().workspace.browser.open, true);
  assert.equal(chat.snapshot().workspace.browser.width, BROWSER_MAX_WIDTH);
  assert.throws(() => chat.updateBrowser({ open: 'yes' }), { message: 'Browser state is unavailable.' });
  assert.throws(() => chat.updateBrowser(null), { message: 'Browser state is unavailable.' });
  assert.throws(() => chat.updateBrowser([]), { message: 'Browser state is unavailable.' });

  // unknown keys are ignored; url changes go through navigateBrowserTab
  const initialTabId = chat.snapshot().workspace.browser.activeTabId;
  chat.updateBrowser({ url: 'https://ignored.test' });
  assert.equal(chat.snapshot().workspace.browser.tabs[0].url, '');

  // navigating the default active tab validates and clears title
  chat.navigateBrowserTab({ tabId: initialTabId, url: 'localhost:3000' });
  let browser = chat.snapshot().workspace.browser;
  assert.equal(browser.tabs[0].url, 'http://localhost:3000/');
  assert.throws(() => chat.navigateBrowserTab({ tabId: initialTabId, url: 'javascript:alert(1)' }), {
    message: 'Unsupported browser address.',
  });
  assert.throws(() => chat.navigateBrowserTab({ tabId: initialTabId, url: 42 }), {
    message: 'Unsupported browser address.',
  });
  assert.throws(() => chat.navigateBrowserTab({ tabId: 'missing', url: 'https://example.com' }), {
    message: 'Browser tab is unavailable.',
  });
  chat.setBrowserTabTitle({ tabId: initialTabId, title: '  Local   app  ' });
  assert.equal(chat.snapshot().workspace.browser.tabs[0].title, 'Local app');
  chat.navigateBrowserTab({ tabId: initialTabId, url: 'https://example.com' });
  assert.equal(chat.snapshot().workspace.browser.tabs[0].title, '');
  chat.setBrowserTabTitle({ tabId: initialTabId, title: '  Local   app  ' });
  chat.navigateBrowserTab({ tabId: initialTabId, url: '' });
  assert.equal(chat.snapshot().workspace.browser.tabs[0].url, '');
  assert.equal(chat.snapshot().workspace.browser.tabs[0].title, '');

  // add, activate, close, last-tab reset, and cap
  chat.newBrowserTab();
  browser = chat.snapshot().workspace.browser;
  assert.equal(browser.tabs.length, 2);
  const secondId = browser.activeTabId;
  assert.notEqual(secondId, initialTabId);
  assert.equal(browser.tabs[1].id, secondId);
  assert.equal(browser.tabs[1].url, '');
  chat.activateBrowserTab(initialTabId);
  assert.equal(chat.snapshot().workspace.browser.activeTabId, initialTabId);
  chat.closeBrowserTab(secondId); // closing inactive keeps active
  assert.equal(chat.snapshot().workspace.browser.activeTabId, initialTabId);
  assert.equal(chat.snapshot().workspace.browser.tabs.length, 1);
  chat.newBrowserTab();
  const thirdId = chat.snapshot().workspace.browser.activeTabId;
  chat.closeBrowserTab(thirdId); // closing active returns to remaining tab
  assert.equal(chat.snapshot().workspace.browser.activeTabId, initialTabId);
  chat.closeBrowserTab(initialTabId); // last tab -> fresh blank active tab
  browser = chat.snapshot().workspace.browser;
  assert.equal(browser.tabs.length, 1);
  assert.equal(browser.tabs[0].url, '');
  assert.notEqual(browser.tabs[0].id, initialTabId);
  assert.equal(browser.activeTabId, browser.tabs[0].id);

  // cap
  for (let i = 1; i < BROWSER_MAX_TABS; i += 1) chat.newBrowserTab();
  assert.equal(chat.snapshot().workspace.browser.tabs.length, BROWSER_MAX_TABS);
  assert.throws(() => chat.newBrowserTab(), { message: 'Browser tab limit reached.' });
  chat.close();
});

test('newBrowserTab inserts after the active tab and honors url and activate options', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-browser-newtab-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();

  const firstId = chat.snapshot().workspace.browser.activeTabId;
  chat.navigateBrowserTab({ tabId: firstId, url: 'https://one.test' });
  chat.newBrowserTab();
  const secondId = chat.snapshot().workspace.browser.activeTabId;
  chat.activateBrowserTab(firstId);
  chat.newBrowserTab({ url: 'example.com', activate: false });
  const browser = chat.snapshot().workspace.browser;
  assert.equal(browser.tabs.length, 3);
  assert.equal(browser.activeTabId, firstId);
  assert.deepEqual(
    browser.tabs.map((tab) => tab.id),
    [firstId, browser.tabs[1].id, secondId],
  );
  assert.equal(browser.tabs[1].url, 'https://example.com/');
  assert.equal(browser.tabs[1].title, '');
  assert.throws(() => chat.newBrowserTab({ url: 'javascript:alert(1)' }), {
    message: 'Unsupported browser address.',
  });
  assert.throws(() => chat.newBrowserTab({ url: 42 }), { message: 'Unsupported browser address.' });
  assert.throws(() => chat.newBrowserTab(null), { message: 'Browser state is unavailable.' });
  assert.throws(() => chat.newBrowserTab('nope'), { message: 'Browser state is unavailable.' });

  const savedProject = chat.currentProjectId;
  chat.currentProjectId = null;
  assert.throws(() => chat.newBrowserTab(), { message: 'Project is unavailable.' });
  chat.currentProjectId = savedProject;
  chat.close();
});

test('browser tabs isolate per project and survive restarts', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-browser-persist-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { projectA, projectB } = seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();

  const aFirst = chat.snapshot().workspace.browser.activeTabId;
  chat.updateBrowser({ open: true, width: 520 });
  chat.navigateBrowserTab({ tabId: aFirst, url: 'https://a.test' });
  chat.setBrowserTabTitle({ tabId: aFirst, title: 'A one' });
  chat.newBrowserTab({ url: 'https://a2.test' });
  const aSecond = chat.snapshot().workspace.browser.activeTabId;

  await chat.openProject(projectB.id);
  assert.deepEqual(chat.snapshot().workspace.browser, defaultBrowserState());
  const bFirst = chat.snapshot().workspace.browser.activeTabId;
  chat.updateBrowser({ open: false, width: 340 });
  chat.navigateBrowserTab({ tabId: bFirst, url: 'https://b.test' });
  chat.setBrowserTabTitle({ tabId: bFirst, title: 'B one' });
  chat.close();

  const reopened = new Chat(harness.adapter, path, dir);
  await reopened.init();
  await reopened.openProject(projectA.id);
  let browser = reopened.snapshot().workspace.browser;
  assert.equal(browser.open, true);
  assert.equal(browser.width, 520);
  assert.equal(browser.activeTabId, aSecond);
  assert.deepEqual(
    browser.tabs.map((tab) => [tab.id, tab.url, tab.title]),
    [
      [aFirst, 'https://a.test/', 'A one'],
      [aSecond, 'https://a2.test/', ''],
    ],
  );
  await reopened.openProject(projectB.id);
  browser = reopened.snapshot().workspace.browser;
  assert.equal(browser.open, false);
  assert.equal(browser.width, 340);
  assert.equal(browser.activeTabId, bFirst);
  assert.deepEqual(
    browser.tabs.map((tab) => [tab.id, tab.url, tab.title]),
    [[bFirst, 'https://b.test/', 'B one']],
  );
  reopened.deleteProject(projectB.id, { force: true });
  const store = new Store(path);
  assert.equal(store.getProjectBrowser(projectB.id), null);
  assert.notEqual(store.getProjectBrowser(projectA.id), null);
  store.close();
  reopened.close();
});

test('legacy v1 browser rows upgrade to v2 on read and persist without emitting', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-browser-legacy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { projectA } = seedWorkspace(path, dir);
  const seedStore = new Store(path);
  seedStore.saveProjectBrowser(projectA.id, { version: 1, open: true, url: 'https://old.test', width: 480 });
  seedStore.close();
  const harness = makeHarness();
  const published = [];
  const chat = new Chat(harness.adapter, path, dir, (snapshot) => published.push(snapshot));
  await chat.init();
  published.length = 0;

  const browser = chat.snapshot().workspace.browser;
  assert.equal(browser.version, 2);
  assert.equal(browser.open, true);
  assert.equal(browser.width, 480);
  assert.equal(browser.tabs.length, 1);
  assert.equal(browser.tabs[0].url, 'https://old.test/');
  assert.equal(browser.tabs[0].title, '');
  assert.equal(browser.activeTabId, browser.tabs[0].id);
  assert.equal(published.length, 0);

  const store = new Store(path);
  const stored = store.getProjectBrowser(projectA.id);
  assert.equal(stored.version, 2);
  assert.equal(stored.tabs[0].id, browser.tabs[0].id);
  assert.equal(stored.tabs[0].url, 'https://old.test/');
  store.close();
  chat.close();
});

test('closing the active tab selects the following tab, or the last tab at the end', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-browser-neighbor-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();

  const first = chat.snapshot().workspace.browser.activeTabId;
  chat.newBrowserTab();
  const second = chat.snapshot().workspace.browser.activeTabId;
  chat.newBrowserTab();
  const third = chat.snapshot().workspace.browser.activeTabId;
  assert.deepEqual(
    chat.snapshot().workspace.browser.tabs.map((tab) => tab.id),
    [first, second, third],
  );
  chat.activateBrowserTab(second);
  chat.closeBrowserTab(second);
  assert.deepEqual(
    chat.snapshot().workspace.browser.tabs.map((tab) => tab.id),
    [first, third],
  );
  assert.equal(chat.snapshot().workspace.browser.activeTabId, third);
  chat.activateBrowserTab(third);
  chat.closeBrowserTab(third);
  assert.deepEqual(
    chat.snapshot().workspace.browser.tabs.map((tab) => tab.id),
    [first],
  );
  assert.equal(chat.snapshot().workspace.browser.activeTabId, first);
  chat.close();
});

test('browser tab mutations reject unknown tabs and skip emits for no-ops', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-browser-noop-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir);
  const harness = makeHarness();
  const published = [];
  const chat = new Chat(harness.adapter, path, dir, (snapshot) => published.push(snapshot));
  await chat.init();
  published.length = 0;
  const tabId = chat.snapshot().workspace.browser.activeTabId;

  chat.setBrowserTabTitle({ tabId, title: 'Example' });
  assert.equal(published.length, 1);
  chat.setBrowserTabTitle({ tabId, title: '  Example ' });
  assert.equal(published.length, 1);
  assert.equal(chat.snapshot().workspace.browser.tabs[0].title, 'Example');

  chat.navigateBrowserTab({ tabId, url: 'https://example.com' });
  assert.equal(published.length, 2);
  assert.equal(published.at(-1).workspace.browser.tabs[0].title, '');
  chat.setBrowserTabTitle({ tabId, title: 'Example' });
  assert.equal(published.length, 3);
  chat.navigateBrowserTab({ tabId, url: 'https://example.com' });
  assert.equal(published.length, 3);
  assert.equal(chat.snapshot().workspace.browser.tabs[0].title, 'Example');

  chat.activateBrowserTab(tabId);
  assert.equal(published.length, 3);
  chat.updateBrowser({});
  chat.updateBrowser({ open: false, width: 420 });
  assert.equal(published.length, 3);

  assert.throws(() => chat.activateBrowserTab('missing'), { message: 'Browser tab is unavailable.' });
  assert.throws(() => chat.closeBrowserTab('missing'), { message: 'Browser tab is unavailable.' });
  assert.throws(() => chat.setBrowserTabTitle({ tabId: 'missing', title: 'x' }), {
    message: 'Browser tab is unavailable.',
  });
  chat.close();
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
