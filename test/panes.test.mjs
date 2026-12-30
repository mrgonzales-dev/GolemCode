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

function parentSplit(node, childId) {
  if (!node || node.type !== 'split') return null;
  if (node.first?.id === childId || node.second?.id === childId) return node;
  return parentSplit(node.first, childId) ?? parentSplit(node.second, childId);
}

function paneByThread(layout, threadId) {
  const tab = layout.tabs[0];
  return listPaneIds(tab.layout)
    .map((id) => findPane(tab.layout, id))
    .find((pane) => pane.threadId === threadId);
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

test('splitPane inserts a focused placeholder second and keeps current thread', async (t) => {
  const { chat } = await makeWorkspace(t);
  await chat.init();
  const before = chat.snapshot();
  const layoutBefore = before.workspace.layout;
  const tabBefore = layoutBefore.tabs[0];
  const focusedBefore = findPane(tabBefore.layout, tabBefore.focusedPaneId);
  assert.equal(focusedBefore.threadId, 'a');
  assert.equal(before.current.id, 'a');

  chat.splitWorkspacePane(focusedBefore.id, 'horizontal');
  let snapshot = chat.snapshot();
  let layout = snapshot.workspace.layout;
  let tab = layout.tabs[0];
  assert.equal(layout.activeTabId, layoutBefore.activeTabId);
  assert.equal(snapshot.current.id, 'a');
  const newPane = findPane(tab.layout, tab.focusedPaneId);
  assert.equal(newPane.threadId, null);
  assert.notEqual(newPane.id, focusedBefore.id);
  const horizontal = parentSplit(tab.layout, newPane.id);
  assert.equal(horizontal.direction, 'horizontal');
  assert.equal(horizontal.first.id, focusedBefore.id);
  assert.equal(horizontal.second.id, newPane.id);
  assert.equal(listPaneIds(tab.layout).length, 3);

  chat.splitWorkspacePane(newPane.id, 'vertical');
  snapshot = chat.snapshot();
  layout = snapshot.workspace.layout;
  tab = layout.tabs[0];
  const verticalPane = findPane(tab.layout, tab.focusedPaneId);
  assert.equal(verticalPane.threadId, null);
  assert.notEqual(verticalPane.id, newPane.id);
  const vertical = parentSplit(tab.layout, verticalPane.id);
  assert.equal(vertical.direction, 'vertical');
  assert.equal(vertical.first.id, newPane.id);
  assert.equal(vertical.second.id, verticalPane.id);
  assert.equal(snapshot.current.id, 'a');
  assert.equal(layout.activeTabId, layoutBefore.activeTabId);

  assert.throws(() => chat.splitWorkspacePane(verticalPane.id, 'diagonal'), /Choose a valid split direction\./);
  assert.throws(() => chat.splitWorkspacePane('missing', 'horizontal'), /Pane is unavailable\./);
});

test('newThreadPane splits active focused pane horizontally with a new placeholder', async (t) => {
  const { chat } = await makeWorkspace(t);
  await chat.init();
  const initial = chat.snapshot();
  const tabBefore = initial.workspace.layout.tabs[0];
  const focusedBefore = findPane(tabBefore.layout, tabBefore.focusedPaneId);
  assert.equal(focusedBefore.threadId, 'a');

  chat.newThreadPane();
  let snapshot = chat.snapshot();
  let layout = snapshot.workspace.layout;
  let tab = layout.tabs[0];
  const newPane = findPane(tab.layout, tab.focusedPaneId);
  assert.equal(newPane.threadId, null);
  assert.notEqual(newPane.id, focusedBefore.id);
  const split = parentSplit(tab.layout, newPane.id);
  assert.equal(split.direction, 'horizontal');
  assert.equal(split.first.id, focusedBefore.id);
  assert.equal(split.second.id, newPane.id);
  assert.equal(layout.activeTabId, initial.workspace.layout.activeTabId);
  assert.equal(snapshot.current.id, 'a');
  assert.equal(listPaneIds(tab.layout).length, 3);

  chat.newWorkspaceTab();
  snapshot = chat.snapshot();
  layout = snapshot.workspace.layout;
  const activeTab = layout.tabs[1];
  assert.equal(layout.activeTabId, activeTab.id);
  const placeholder = findPane(activeTab.layout, activeTab.focusedPaneId);
  assert.equal(placeholder.threadId, null);
  chat.newThreadPane();
  snapshot = chat.snapshot();
  layout = snapshot.workspace.layout;
  assert.equal(layout.activeTabId, activeTab.id);
  const activeAfter = layout.tabs.find((entry) => entry.id === activeTab.id);
  assert.equal(listPaneIds(activeAfter.layout).length, 2);
  assert.equal(listPaneIds(layout.tabs[0].layout).length, 3);
  const newActivePane = findPane(activeAfter.layout, activeAfter.focusedPaneId);
  assert.equal(newActivePane.threadId, null);
  assert.notEqual(newActivePane.id, placeholder.id);
  const activeSplit = parentSplit(activeAfter.layout, newActivePane.id);
  assert.equal(activeSplit.direction, 'horizontal');
  assert.equal(activeSplit.first.id, placeholder.id);
  assert.equal(snapshot.current.id, 'a');
});

test('newTab creates active tab with placeholder; closeTab rules reset or activate neighbor', async (t) => {
  const { chat } = await makeWorkspace(t);
  await chat.init();
  const initial = chat.snapshot();
  const tab1 = initial.workspace.layout.tabs[0];
  assert.equal(initial.current.id, 'a');

  chat.newWorkspaceTab();
  let snapshot = chat.snapshot();
  let layout = snapshot.workspace.layout;
  assert.equal(layout.tabs.length, 2);
  const tab2 = layout.tabs[1];
  assert.equal(layout.activeTabId, tab2.id);
  assert.equal(tab2.title, '');
  assert.equal(listPaneIds(tab2.layout).length, 1);
  const pane2 = findPane(tab2.layout, tab2.focusedPaneId);
  assert.equal(pane2.threadId, null);
  assert.equal(snapshot.current.id, 'a');

  chat.closeWorkspaceTab(tab2.id);
  snapshot = chat.snapshot();
  layout = snapshot.workspace.layout;
  assert.equal(layout.tabs.length, 1);
  assert.equal(layout.activeTabId, tab1.id);
  assert.equal(snapshot.current.id, 'a');
  assert.equal(findPane(layout.tabs[0].layout, layout.tabs[0].focusedPaneId).threadId, 'a');

  chat.renameWorkspaceTab(tab1.id, 'Main');
  chat.closeWorkspaceTab(tab1.id);
  snapshot = chat.snapshot();
  layout = snapshot.workspace.layout;
  assert.equal(layout.tabs.length, 1);
  assert.equal(layout.tabs[0].id, tab1.id);
  assert.equal(layout.tabs[0].title, '');
  const replacement = findPane(layout.tabs[0].layout, layout.tabs[0].focusedPaneId);
  assert.equal(replacement.threadId, null);
  assert.equal(snapshot.current.id, 'a');
  assert.equal(layout.activeTabId, tab1.id);

  chat.newWorkspaceTab();
  const inactiveTabId = chat.snapshot().workspace.layout.tabs[1].id;
  chat.newWorkspaceTab();
  snapshot = chat.snapshot();
  layout = snapshot.workspace.layout;
  const activeTabId = layout.tabs[2].id;
  assert.equal(layout.activeTabId, activeTabId);
  chat.closeWorkspaceTab(inactiveTabId);
  snapshot = chat.snapshot();
  layout = snapshot.workspace.layout;
  assert.equal(layout.tabs.length, 2);
  assert.equal(layout.activeTabId, activeTabId);
  assert.equal(snapshot.current.id, 'a');
  assert.throws(() => chat.closeWorkspaceTab('missing'), /Tab is unavailable\./);
});

test('closePane collapses tree, updates focus/current, closes empty non-last tab, resets last tab', async (t) => {
  const { chat } = await makeWorkspace(t);
  await chat.init();
  let layout = chat.snapshot().workspace.layout;
  const tabId = layout.tabs[0].id;
  const bPane = paneByThread(layout, 'b');
  assert.ok(bPane);
  chat.focusWorkspacePane(bPane.id);
  assert.equal(chat.snapshot().current.id, 'b');

  chat.closeWorkspacePane(bPane.id);
  let snapshot = chat.snapshot();
  layout = snapshot.workspace.layout;
  let tab = layout.tabs[0];
  assert.equal(listPaneIds(tab.layout).length, 1);
  assert.equal(findPane(tab.layout, tab.focusedPaneId).threadId, 'a');
  assert.equal(snapshot.current.id, 'a');

  chat.newWorkspaceTab();
  layout = chat.snapshot().workspace.layout;
  const tab2 = layout.tabs[1];
  const tab2Pane = findPane(tab2.layout, tab2.focusedPaneId);
  chat.closeWorkspacePane(tab2Pane.id);
  snapshot = chat.snapshot();
  layout = snapshot.workspace.layout;
  assert.equal(layout.tabs.length, 1);
  assert.equal(layout.activeTabId, tabId);
  assert.equal(findPane(layout.tabs[0].layout, layout.tabs[0].focusedPaneId).threadId, 'a');
  assert.equal(snapshot.current.id, 'a');

  chat.splitWorkspacePane(layout.tabs[0].focusedPaneId, 'horizontal');
  layout = chat.snapshot().workspace.layout;
  const placeholderPaneId = layout.tabs[0].focusedPaneId;
  assert.equal(findPane(layout.tabs[0].layout, placeholderPaneId).threadId, null);
  chat.closeWorkspacePane(placeholderPaneId);
  snapshot = chat.snapshot();
  layout = snapshot.workspace.layout;
  tab = layout.tabs[0];
  assert.equal(listPaneIds(tab.layout).length, 1);
  assert.equal(findPane(tab.layout, tab.focusedPaneId).threadId, 'a');
  assert.equal(snapshot.current.id, 'a');

  const lastPaneId = tab.focusedPaneId;
  chat.renameWorkspaceTab(tab.id, 'Main');
  chat.closeWorkspacePane(lastPaneId);
  snapshot = chat.snapshot();
  layout = snapshot.workspace.layout;
  tab = layout.tabs[0];
  assert.equal(layout.tabs.length, 1);
  assert.equal(tab.id, tabId);
  assert.equal(tab.title, '');
  const fresh = findPane(tab.layout, tab.focusedPaneId);
  assert.ok(fresh);
  assert.equal(fresh.threadId, null);
  assert.notEqual(fresh.id, lastPaneId);
  assert.equal(snapshot.current.id, 'a');
  assert.equal(layout.activeTabId, tabId);
  assert.throws(() => chat.closeWorkspacePane('missing'), /Pane is unavailable\./);
});

test('resetPane replaces leaf with fresh placeholder preserving position and focus', async (t) => {
  const { chat, projectA } = await makeWorkspace(t);
  await chat.init();
  let layout = chat.snapshot().workspace.layout;
  const tab = layout.tabs[0];
  const aPane = paneByThread(layout, 'a');
  const bPane = paneByThread(layout, 'b');
  assert.ok(aPane);
  assert.ok(bPane);
  chat.focusWorkspacePane(aPane.id);
  assert.equal(chat.snapshot().current.id, 'a');

  chat.resetWorkspacePane(aPane.id);
  const snapshot = chat.snapshot();
  layout = snapshot.workspace.layout;
  const updatedTab = layout.tabs[0];
  assert.equal(updatedTab.layout.type, 'split');
  assert.equal(updatedTab.layout.second.id, bPane.id);
  assert.equal(updatedTab.layout.second.threadId, 'b');
  assert.equal(updatedTab.layout.first.type, 'pane');
  assert.equal(updatedTab.layout.first.threadId, null);
  assert.notEqual(updatedTab.layout.first.id, aPane.id);
  assert.equal(updatedTab.focusedPaneId, updatedTab.layout.first.id);
  assert.equal(layout.activeTabId, tab.id);
  assert.equal(snapshot.current.id, 'a');
  assert.equal(
    chat.records.some((record) => record.id === 'a'),
    true,
  );
  assert.equal(chat.workspaceLayouts.get(projectA.id).tabs[0].focusedPaneId, updatedTab.layout.first.id);
  assert.throws(() => chat.resetWorkspacePane('missing'), /Pane is unavailable\./);
});

test('renameTab trims/collapses, caps at 60, empty resets; resizeSplit clamps ratio', async (t) => {
  const { chat } = await makeWorkspace(t);
  await chat.init();
  const layout = chat.snapshot().workspace.layout;
  const tabId = layout.tabs[0].id;
  const splitId = layout.tabs[0].layout.id;

  chat.renameWorkspaceTab(tabId, '  Main   Tab  ');
  assert.equal(chat.snapshot().workspace.layout.tabs[0].title, 'Main Tab');
  const maxTitle = 'x'.repeat(60);
  chat.renameWorkspaceTab(tabId, maxTitle);
  assert.equal(chat.snapshot().workspace.layout.tabs[0].title, maxTitle);
  assert.throws(() => chat.renameWorkspaceTab(tabId, 'x'.repeat(61)), /Name the tab in under 60 characters\./);
  assert.equal(chat.snapshot().workspace.layout.tabs[0].title, maxTitle);
  chat.renameWorkspaceTab(tabId, '   ');
  assert.equal(chat.snapshot().workspace.layout.tabs[0].title, '');
  assert.throws(() => chat.renameWorkspaceTab('missing', 'x'), /Tab is unavailable\./);

  chat.resizeWorkspaceSplit(splitId, 0.01);
  assert.equal(chat.snapshot().workspace.layout.tabs[0].layout.ratio, 0.15);
  chat.resizeWorkspaceSplit(splitId, 0.99);
  assert.equal(chat.snapshot().workspace.layout.tabs[0].layout.ratio, 0.85);
  chat.resizeWorkspaceSplit(splitId, 0.4);
  assert.equal(chat.snapshot().workspace.layout.tabs[0].layout.ratio, 0.4);
  assert.throws(() => chat.resizeWorkspaceSplit('missing', 0.5), /Split is unavailable\./);

  chat.splitWorkspacePane(layout.tabs[0].focusedPaneId, 'horizontal');
  const splitLayout = chat.snapshot().workspace.layout;
  const newPaneId = splitLayout.tabs[0].focusedPaneId;
  const nestedSplitId = parentSplit(splitLayout.tabs[0].layout, newPaneId).id;
  chat.newWorkspaceTab();
  chat.resizeWorkspaceSplit(nestedSplitId, 0.25);
  const tab1After = chat.snapshot().workspace.layout.tabs[0];
  assert.equal(parentSplit(tab1After.layout, newPaneId).ratio, 0.25);
});

test('sendNewThread validates placeholder, binds pane on success, keeps placeholder and draft on failure', async (t) => {
  const { chat, harness, projectA } = await makeWorkspace(t);
  await chat.init();
  await chat.refresh();
  chat.newWorkspaceTab();
  let snapshot = chat.snapshot();
  const tab2 = snapshot.workspace.layout.tabs[1];
  const paneId = tab2.focusedPaneId;
  const recordsBefore = chat.records.map((record) => record.id);
  const currentBefore = snapshot.current.id;
  const rootsBefore = projectRootRecords(chat, projectA.id).map((record) => record.id);
  assert.equal(snapshot.workspace.layout.activeTabId, tab2.id);

  await assert.rejects(
    () => chat.sendNewThread({ projectId: 'missing', paneId, text: 'x', model }),
    /Project is unavailable\./,
  );
  await assert.rejects(
    () => chat.sendNewThread({ projectId: projectA.id, paneId: 'missing', text: 'x', model }),
    /Pane is unavailable\./,
  );
  await assert.rejects(
    () => chat.sendNewThread({ projectId: projectA.id, paneId, text: '   ', model }),
    /Enter a message or attach a file\./,
  );
  snapshot = chat.snapshot();
  let activeTab = snapshot.workspace.layout.tabs.find((tab) => tab.id === tab2.id);
  assert.equal(findPane(activeTab.layout, paneId).threadId, null);

  harness.state.startTurnError = new Error('boom');
  await assert.rejects(
    () => chat.sendNewThread({ projectId: projectA.id, paneId, text: 'hello draft', model }),
    /boom/,
  );
  snapshot = chat.snapshot();
  activeTab = snapshot.workspace.layout.tabs.find((tab) => tab.id === tab2.id);
  assert.equal(activeTab.focusedPaneId, paneId);
  assert.equal(findPane(activeTab.layout, paneId).threadId, null);
  assert.deepEqual(
    chat.records.map((record) => record.id),
    recordsBefore,
  );
  assert.equal(snapshot.current.id, currentBefore);
  assert.equal(snapshot.workspace.layout.activeTabId, tab2.id);

  harness.state.startTurnError = null;
  const result = await chat.sendNewThread({ projectId: projectA.id, paneId, text: 'hello draft', model });
  assert.equal(typeof result.chatId, 'string');
  assert.equal(rootsBefore.includes(result.chatId), false);
  snapshot = chat.snapshot();
  const layout = snapshot.workspace.layout;
  const boundTab = layout.tabs.find((tab) => tab.id === tab2.id);
  const bound = findPane(boundTab.layout, paneId);
  assert.equal(bound.threadId, result.chatId);
  assert.equal(boundTab.focusedPaneId, paneId);
  assert.equal(layout.activeTabId, tab2.id);
  assert.equal(snapshot.current.id, result.chatId);
  assert.equal(snapshot.currentProjectId, projectA.id);
  assert.equal(snapshot.selectedAgentId, null);
  const record = chat.records.find((entry) => entry.id === result.chatId);
  assert.ok(record);
  assert.equal(record.projectId, projectA.id);
  assert.equal(record.title, 'hello draft');
  assert.equal(record.turns.length, 1);
  assert.equal(record.turns[0].text, 'hello draft');
  assert.deepEqual(
    projectRootRecords(chat, projectA.id)
      .map((entry) => entry.id)
      .sort(),
    [...rootsBefore, result.chatId].sort(),
  );

  await assert.rejects(
    () => chat.sendNewThread({ projectId: projectA.id, paneId, text: 'again', model }),
    /Pane is unavailable\./,
  );
  assert.equal(projectRootRecords(chat, projectA.id).length, rootsBefore.length + 1);
});

test('sendNewThread rejects a concurrent second send for the same pane', async (t) => {
  const { chat, harness, projectA } = await makeWorkspace(t);
  await chat.init();
  await chat.refresh();
  chat.newWorkspaceTab();
  const paneId = chat.snapshot().workspace.layout.tabs[1].focusedPaneId;
  let release;
  harness.state.startTurnGate = new Promise((resolve) => {
    release = resolve;
  });
  const first = chat.sendNewThread({ projectId: projectA.id, paneId, text: 'first', model });
  await assert.rejects(
    () => chat.sendNewThread({ projectId: projectA.id, paneId, text: 'second', model }),
    /Pane is unavailable\./,
  );
  release();
  const result = await first;
  harness.state.startTurnGate = null;
  const roots = projectRootRecords(chat, projectA.id);
  assert.equal(roots.filter((entry) => entry.id !== 'a' && entry.id !== 'b').length, 1);
  const tab = chat.snapshot().workspace.layout.tabs[1];
  assert.equal(findPane(tab.layout, paneId).threadId, result.chatId);
});

test('removeChat prunes deleted thread pane and keeps layout valid', async (t) => {
  const { chat, path, projectA, projectB } = await makeWorkspace(t);
  await chat.init();
  chat.snapshot();
  let layout = chat.snapshot().workspace.layout;
  const bPane = paneByThread(layout, 'b');
  assert.ok(bPane);
  chat.focusWorkspacePane(bPane.id);
  assert.equal(chat.snapshot().current.id, 'b');

  chat.remove('b');
  let snapshot = chat.snapshot();
  layout = snapshot.workspace.layout;
  let tab = layout.tabs[0];
  assert.equal(
    chat.records.some((record) => record.id === 'b'),
    false,
  );
  assert.equal(listPaneIds(tab.layout).length, 1);
  assert.equal(findPane(tab.layout, tab.focusedPaneId).threadId, 'a');
  assert.equal(snapshot.current.id, 'a');
  let store = new Store(path);
  assert.deepEqual(store.getProjectLayout(projectA.id), layout);
  assert.equal(store.getMeta('current_chat'), 'a');
  store.close();

  const aPaneId = tab.focusedPaneId;
  chat.remove('a');
  snapshot = chat.snapshot();
  layout = snapshot.workspace.layout;
  tab = layout.tabs[0];
  assert.equal(layout.tabs.length, 1);
  assert.equal(tab.title, '');
  const fresh = findPane(tab.layout, tab.focusedPaneId);
  assert.ok(fresh);
  assert.equal(fresh.threadId, null);
  assert.notEqual(fresh.id, aPaneId);
  assert.equal(
    chat.records.some((record) => record.id === 'a'),
    false,
  );
  assert.equal(snapshot.currentProjectId, projectA.id);
  store = new Store(path);
  assert.deepEqual(store.getProjectLayout(projectA.id), layout);
  store.close();

  chat.openProject(projectB.id);
  const projectBLayout = chat.snapshot().workspace.layout;
  assert.equal(findPaneByThread(projectBLayout.tabs[0].layout, 'c').threadId, 'c');
  chat.openProject(projectA.id);
  chat.remove('c');
  store = new Store(path);
  const persistedB = store.getProjectLayout(projectB.id);
  store.close();
  assert.equal(findPaneByThread(persistedB.tabs[0].layout, 'c'), null);
  const persistedPane = findPane(persistedB.tabs[0].layout, persistedB.tabs[0].focusedPaneId);
  assert.ok(persistedPane);
  assert.equal(persistedPane.threadId, null);
});

test('layout persists across reopen after structural mutations', async (t) => {
  const { chat, path, dir, projectA } = await makeWorkspace(t);
  await chat.init();
  const initial = chat.snapshot().workspace.layout;
  const tab1 = initial.tabs[0];
  chat.splitWorkspacePane(tab1.focusedPaneId, 'vertical');
  let layout = chat.snapshot().workspace.layout;
  const newPaneId = layout.tabs[0].focusedPaneId;
  const nestedSplit = parentSplit(layout.tabs[0].layout, newPaneId);
  chat.resizeWorkspaceSplit(nestedSplit.id, 0.3);
  chat.newWorkspaceTab();
  const tab2 = chat.snapshot().workspace.layout.tabs[1];
  chat.renameWorkspaceTab(tab2.id, '  Scratch   pad ');
  const beforeClose = chat.snapshot().workspace.layout;
  chat.close();

  const reopened = new Chat(makeHarness().adapter, path, dir);
  t.after(() => reopened.close());
  await reopened.init();
  reopened.openProject(projectA.id);
  const after = reopened.snapshot().workspace.layout;
  assert.deepEqual(after, beforeClose);
  assert.equal(parentSplit(after.tabs[0].layout, newPaneId).ratio, 0.3);
  assert.equal(after.tabs[1].title, 'Scratch pad');
  const store = new Store(path);
  assert.deepEqual(store.getProjectLayout(projectA.id), beforeClose);
  store.close();
});
