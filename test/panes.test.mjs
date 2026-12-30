import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Chat } from '../src/engine/chat/index.mjs';
import { layoutSnapshot, projectRootRecords } from '../src/engine/chat/panes.mjs';
import { Store } from '../src/engine/storage/index.mjs';
import { createPane, createSplit, findPane, findPaneByThread, listPaneIds } from '../src/shared/workspaceLayout.js';
import { createProviderHarness } from './helpers/providerHarness.mjs';

const model = { providerID: 'test', id: 'demo' };

function makeHarness() {
  const harness = createProviderHarness({
    models: [{ ...model, variants: ['high'], images: true }],
  });
  return { ...harness, adapter: harness.registry };
}

async function makeWorkspace(t, seed = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'golem-panes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const rootA = resolve(dir, 'alpha');
  const rootB = resolve(dir, 'beta');
  await mkdir(rootA, { recursive: true });
  await mkdir(rootB, { recursive: true });
  const store = new Store(path);
  const projectA = { id: crypto.randomUUID(), title: 'Alpha', workspaceRoot: rootA, created: 1, updated: 10 };
  const projectB = { id: crypto.randomUUID(), title: 'Beta', workspaceRoot: rootB, created: 1, updated: 20 };
  store.saveProject(projectA);
  store.saveProject(projectB);
  store.saveChat({
    id: 'a',
    projectId: projectA.id,
    directory: rootA,
    title: 'Thread A',
    updated: 20,
    created: 20,
    session: 'a-session',
    selection: model,
  });
  store.saveChat({
    id: 'b',
    projectId: projectA.id,
    directory: rootA,
    title: 'Thread B',
    updated: 10,
    created: 10,
    session: 'b-session',
    selection: model,
  });
  store.saveChat({
    id: 'c',
    projectId: projectB.id,
    directory: rootB,
    title: 'Thread C',
    updated: 30,
    created: 30,
    session: 'c-session',
    selection: model,
  });
  store.saveChat({
    id: 'agent-a',
    parentId: 'a',
    projectId: projectA.id,
    directory: rootA,
    title: 'Agent A',
    updated: 25,
    created: 25,
    session: 'agent-a-session',
    selection: model,
  });
  if (typeof seed.beforeClose === 'function') seed.beforeClose(store, { projectA, projectB });
  store.setCurrent('a');
  store.setCurrentProject(projectA.id);
  store.close();
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir, seed.publish);
  t.after(() => chat.close());
  return { dir, path, rootA, rootB, projectA, projectB, harness, chat };
}

test('snapshot exposes default layout with every project thread and no agents', async (t) => {
  const { chat, projectA } = await makeWorkspace(t);
  await chat.init();
  const snapshot = chat.snapshot();
  const layout = snapshot.workspace.layout;
  const tab = layout.tabs[0];
  assert.equal(layout.tabs.length, 1);
  assert.equal(tab.title, '');
  const ids = listPaneIds(tab.layout)
    .map((id) => findPane(tab.layout, id).threadId)
    .sort();
  assert.deepEqual(ids, ['a', 'b']);
  assert.equal(snapshot.workspace.projectId, projectA.id);
  assert.equal(layout.activeTabId, tab.id);
  assert.equal(tab.focusedPaneId, listPaneIds(tab.layout)[0]);
  assert.deepEqual(
    projectRootRecords(chat, projectA.id).map((record) => record.id),
    ['a', 'b'],
  );
  const clone = layoutSnapshot(chat);
  assert.deepEqual(clone, layout);
  assert.notEqual(clone, chat.workspaceLayouts.get(projectA.id));
  clone.tabs[0].title = 'Changed';
  assert.equal(chat.snapshot().workspace.layout.tabs[0].title, '');
});

test('default layout persists with stable ids and placeholders for empty projects', async (t) => {
  const { chat, path, dir } = await makeWorkspace(t);
  await chat.init();
  const emptyRoot = join(dir, 'empty');
  await mkdir(emptyRoot);
  const projectC = chat.createProject({ workspaceRoot: emptyRoot }).project;
  chat.openProject(projectC.id);
  const first = chat.snapshot().workspace.layout;
  assert.equal(first.tabs.length, 1);
  const firstIds = listPaneIds(first.tabs[0].layout);
  assert.equal(firstIds.length, 1);
  const firstPane = findPane(first.tabs[0].layout, firstIds[0]);
  assert.equal(firstPane.threadId, null);
  const tabId = first.tabs[0].id;
  const paneId = firstPane.id;
  chat.close();

  const reopened = new Chat(makeHarness().adapter, path, dir);
  t.after(() => reopened.close());
  await reopened.init();
  reopened.openProject(projectC.id);
  const second = reopened.snapshot().workspace.layout;
  assert.equal(second.tabs.length, 1);
  assert.equal(second.tabs[0].id, tabId);
  assert.equal(second.tabs[0].title, '');
  const secondIds = listPaneIds(second.tabs[0].layout);
  assert.deepEqual(secondIds, [paneId]);
  assert.equal(findPane(second.tabs[0].layout, paneId).threadId, null);
});

test('focusWorkspacePane and setWorkspaceTab sync chat.current and persist', async (t) => {
  const { chat, path, projectA } = await makeWorkspace(t);
  await chat.init();
  const initial = chat.snapshot().workspace.layout;
  const tab1 = initial.tabs[0];
  const bPane = listPaneIds(tab1.layout)
    .map((id) => findPane(tab1.layout, id))
    .find((pane) => pane.threadId === 'b');
  assert.ok(bPane);
  chat.focusWorkspacePane(bPane.id);
  let snapshot = chat.snapshot();
  assert.equal(snapshot.current.id, 'b');
  assert.equal(snapshot.workspace.layout.activeTabId, tab1.id);
  assert.equal(snapshot.workspace.layout.tabs[0].focusedPaneId, bPane.id);
  assert.equal(chat.selectedAgentId, null);

  const layout = chat.workspaceLayouts.get(projectA.id);
  const tab2Id = 'tab-2';
  const placeholder = createPane(null, 'pane-2');
  layout.tabs.push({ id: tab2Id, title: 'Scratch', focusedPaneId: placeholder.id, layout: placeholder });

  chat.setWorkspaceTab(tab2Id);
  snapshot = chat.snapshot();
  assert.equal(snapshot.current.id, 'b');
  assert.equal(snapshot.workspace.layout.activeTabId, tab2Id);
  assert.equal(snapshot.workspace.layout.tabs.find((tab) => tab.id === tab2Id).focusedPaneId, placeholder.id);

  chat.setWorkspaceTab(tab1.id);
  snapshot = chat.snapshot();
  assert.equal(snapshot.current.id, 'b');
  assert.equal(snapshot.workspace.layout.activeTabId, tab1.id);
  assert.equal(snapshot.workspace.layout.tabs[0].focusedPaneId, bPane.id);

  const store = new Store(path);
  const persisted = store.getProjectLayout(projectA.id);
  assert.equal(persisted.activeTabId, tab1.id);
  assert.equal(persisted.tabs.length, 2);
  assert.equal(persisted.tabs[0].focusedPaneId, bPane.id);
  assert.equal(store.getMeta('current_chat'), 'b');
  store.close();

  assert.throws(() => chat.setWorkspaceTab('missing'), /Tab is unavailable\./);
  assert.throws(() => chat.focusWorkspacePane('missing'), /Pane is unavailable\./);
});

test('openWorkspaceThread focuses existing pane or inserts new pane without duplicating', async (t) => {
  const { chat, harness, projectA, projectB } = await makeWorkspace(t);
  await chat.init();
  await chat.refresh();

  let layout = chat.snapshot().workspace.layout;
  const tab = layout.tabs[0];
  const panesBefore = listPaneIds(tab.layout);
  const bPaneId = panesBefore.find((id) => findPane(tab.layout, id).threadId === 'b');
  chat.openWorkspaceThread('b');
  layout = chat.snapshot().workspace.layout;
  assert.equal(listPaneIds(layout.tabs[0].layout).length, panesBefore.length);
  assert.equal(layout.tabs[0].focusedPaneId, bPaneId);
  assert.equal(chat.snapshot().current.id, 'b');
  assert.equal(findPaneByThread(layout.tabs[0].layout, 'b').id, bPaneId);
  assert.equal(
    listPaneIds(layout.tabs[0].layout).filter((id) => findPane(layout.tabs[0].layout, id).threadId === 'b').length,
    1,
  );

  const cached = chat.workspaceLayouts.get(projectA.id);
  const tab2 = { id: 'tab-2', title: 'Scratch', focusedPaneId: 'pane-2', layout: createPane(null, 'pane-2') };
  cached.tabs.push(tab2);
  chat.setWorkspaceTab(tab2.id);
  chat.openWorkspaceThread('b');
  layout = chat.snapshot().workspace.layout;
  assert.equal(layout.activeTabId, tab.id);
  assert.equal(layout.tabs[0].focusedPaneId, bPaneId);
  assert.equal(listPaneIds(cached.tabs[0].layout).length, panesBefore.length);

  chat.newChat(projectA.id);
  await chat.send({ text: 'new thread d', model });
  harness.emit('turn.completed', { status: 'completed' });
  const newThreadId = chat.snapshot().current.id;
  assert.equal(['a', 'b', 'c'].includes(newThreadId), false);
  const beforeD = listPaneIds(chat.snapshot().workspace.layout.tabs[0].layout).length;
  chat.openWorkspaceThread(newThreadId);
  layout = chat.snapshot().workspace.layout;
  const activeTab = layout.tabs.find((entry) => entry.id === layout.activeTabId);
  assert.equal(activeTab.id, tab.id);
  assert.equal(listPaneIds(activeTab.layout).length, beforeD + 1);
  const focused = findPane(activeTab.layout, activeTab.focusedPaneId);
  assert.equal(focused.threadId, newThreadId);
  assert.equal(chat.snapshot().current.id, newThreadId);

  chat.openWorkspaceThread('c');
  const switched = chat.snapshot();
  assert.equal(switched.currentProjectId, projectB.id);
  assert.equal(switched.current.id, 'c');
  assert.equal(switched.workspace.projectId, projectB.id);
  const projectBLayout = switched.workspace.layout;
  assert.equal(projectBLayout.tabs.length, 1);
  const projectBPaneIds = listPaneIds(projectBLayout.tabs[0].layout);
  assert.equal(projectBPaneIds.length, 1);
  assert.equal(findPane(projectBLayout.tabs[0].layout, projectBPaneIds[0]).threadId, 'c');
  assert.equal(projectBLayout.tabs[0].focusedPaneId, projectBPaneIds[0]);
  assert.equal(chat.workspaceLayouts.get(projectA.id).tabs.length, 2);

  assert.throws(() => chat.openWorkspaceThread('agent-a'), /Chat is unavailable\./);
  assert.throws(() => chat.openWorkspaceThread('missing'), /Chat is unavailable\./);
});

test('cross-project open clears models before the first emitted snapshot', async (t) => {
  const emitted = [];
  const { chat, harness, projectB } = await makeWorkspace(t, {
    publish: (snapshot) => emitted.push(snapshot),
  });
  await chat.init();
  await chat.refresh();
  assert.equal(chat.models.length, 1);
  const originalCatalog = harness.provider.catalog;
  let releaseCatalog;
  harness.provider.catalog = (input) =>
    new Promise((resolve) => {
      releaseCatalog = () => resolve(originalCatalog.call(harness.provider, input));
    });
  emitted.length = 0;
  chat.openWorkspaceThread('c');
  assert.equal(emitted.length >= 1, true);
  const first = emitted[0];
  assert.equal(first.current.id, 'c');
  assert.equal(first.currentProjectId, projectB.id);
  assert.equal(first.workspace.projectId, projectB.id);
  assert.deepEqual(first.models, []);
  assert.equal(chat.connection, 'connecting');
  releaseCatalog();
  for (let index = 0; index < 100 && chat.snapshot().connection !== 'ready'; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.equal(chat.connection, 'ready');
  assert.equal(emitted.at(-1).connection, 'ready');
});

test('stale stored layout is normalized and repaired on load', async (t) => {
  const { chat, path, projectB } = await makeWorkspace(t, {
    beforeClose(store, { projectA, projectB }) {
      store.saveProjectLayout(projectA.id, {
        version: 1,
        activeTabId: 'tab-a',
        tabs: [
          {
            id: 'tab-a',
            title: '  Main   tab ',
            focusedPaneId: 'p-missing',
            layout: createSplit(
              createSplit(createPane('a', 'p-a1'), createPane('missing', 'p-missing'), {
                id: 's-1',
                direction: 'horizontal',
                ratio: 0.5,
              }),
              createPane('a', 'p-a2'),
              { id: 's-2', direction: 'vertical', ratio: 0.5 },
            ),
          },
        ],
      });
      store.saveProjectLayout(projectB.id, {
        version: 1,
        activeTabId: 'tab-b',
        tabs: [
          {
            id: 'tab-b',
            title: 'Broken',
            focusedPaneId: 'x',
            layout: {
              type: 'split',
              id: 's-b',
              direction: 'horizontal',
              ratio: 0.5,
              first: null,
              second: { type: 'pane', id: 'bad', threadId: 'missing' },
            },
          },
        ],
      });
    },
  });
  await chat.init();
  const layout = chat.snapshot().workspace.layout;
  assert.equal(layout.tabs.length, 1);
  assert.equal(layout.activeTabId, 'tab-a');
  assert.equal(layout.tabs[0].title, 'Main tab');
  const paneIds = listPaneIds(layout.tabs[0].layout);
  assert.deepEqual(paneIds, ['p-a1']);
  assert.equal(findPane(layout.tabs[0].layout, 'p-a1').threadId, 'a');
  assert.equal(layout.tabs[0].focusedPaneId, 'p-a1');
  assert.equal(findPaneByThread(layout.tabs[0].layout, 'a').id, 'p-a1');
  const store = new Store(path);
  assert.deepEqual(store.getProjectLayout(chat.currentProjectId), layout);
  store.close();

  chat.openProject(projectB.id);
  const layoutB = chat.snapshot().workspace.layout;
  const paneIdsB = listPaneIds(layoutB.tabs[0].layout);
  assert.equal(paneIdsB.length, 1);
  assert.equal(findPane(layoutB.tabs[0].layout, paneIdsB[0]).threadId, 'c');
  assert.equal(layoutB.tabs[0].title, '');
  const check = new Store(path);
  const persistedB = check.getProjectLayout(projectB.id);
  assert.deepEqual(persistedB, layoutB);
  check.close();
});

test('deleteProject drops layout row and cached layout', async (t) => {
  const { chat, path, projectA, projectB } = await makeWorkspace(t);
  await chat.init();
  chat.snapshot();
  chat.openProject(projectB.id);
  chat.snapshot();
  assert.equal(chat.workspaceLayouts.has(projectB.id), true);
  const before = new Store(path);
  assert.ok(before.getProjectLayout(projectB.id));
  before.close();

  chat.deleteProject(projectB.id, { force: true });
  assert.equal(chat.workspaceLayouts.has(projectB.id), false);
  assert.equal(chat.currentProjectId, projectA.id);
  const snapshot = chat.snapshot();
  assert.equal(snapshot.workspace.projectId, projectA.id);
  const rootA = snapshot.workspace.layout.tabs[0];
  assert.deepEqual(
    listPaneIds(rootA.layout)
      .map((id) => findPane(rootA.layout, id).threadId)
      .sort(),
    ['a', 'b'],
  );
  const after = new Store(path);
  assert.equal(after.getProjectLayout(projectB.id), null);
  assert.ok(after.getProjectLayout(projectA.id));
  after.close();
});
