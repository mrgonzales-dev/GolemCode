import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Chat } from '../src/engine/chat/index.mjs';
import { layoutFocusedThreadId, layoutSnapshot, projectRootRecords } from '../src/engine/chat/panes.mjs';
import { Store } from '../src/engine/storage/index.mjs';
import {
  createPane,
  createSplit,
  findPane,
  findPaneByThread,
  firstPaneId,
  listPaneIds,
  normalizePaneSelection,
} from '../src/shared/workspaceLayout.js';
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

function splitById(node, splitId) {
  if (!node || node.type !== 'split') return null;
  if (node.id === splitId) return node;
  return splitById(node.first, splitId) ?? splitById(node.second, splitId);
}

function paneByThread(layout, threadId) {
  return listPaneIds(layout.layout)
    .map((id) => findPane(layout.layout, id))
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
  assert.equal(layout.version, 2);
  assert.equal(layout.tabs, undefined);
  const ids = listPaneIds(layout.layout)
    .map((id) => findPane(layout.layout, id).threadId)
    .sort();
  assert.deepEqual(ids, ['a', 'b']);
  assert.equal(snapshot.workspace.projectId, projectA.id);
  assert.equal(layout.focusedPaneId, firstPaneId(layout.layout));
  assert.deepEqual(
    projectRootRecords(chat, projectA.id).map((record) => record.id),
    ['a', 'b'],
  );
  const clone = layoutSnapshot(chat);
  assert.deepEqual(clone, layout);
  assert.notEqual(clone, chat.workspaceLayouts.get(projectA.id));
  clone.layout.id = 'Changed';
  assert.notEqual(chat.snapshot().workspace.layout.layout.id, 'Changed');
});

test('default layout persists with stable ids and placeholders for empty projects', async (t) => {
  const { chat, path, dir } = await makeWorkspace(t);
  await chat.init();
  const emptyRoot = join(dir, 'empty');
  await mkdir(emptyRoot);
  const projectC = chat.createProject({ workspaceRoot: emptyRoot }).project;
  chat.openProject(projectC.id);
  const first = chat.snapshot().workspace.layout;
  assert.equal(first.version, 2);
  const firstIds = listPaneIds(first.layout);
  assert.equal(firstIds.length, 1);
  const firstPane = findPane(first.layout, firstIds[0]);
  assert.equal(firstPane.threadId, null);
  assert.equal(first.focusedPaneId, firstPane.id);
  const paneId = firstPane.id;
  chat.close();

  const reopened = new Chat(makeHarness().adapter, path, dir);
  t.after(() => reopened.close());
  await reopened.init();
  reopened.openProject(projectC.id);
  const second = reopened.snapshot().workspace.layout;
  assert.equal(second.version, 2);
  assert.equal(second.layout.id, paneId);
  assert.equal(second.focusedPaneId, paneId);
  assert.equal(findPane(second.layout, paneId).threadId, null);
});

test('focusWorkspacePane syncs chat.current and persists', async (t) => {
  const { chat, path, projectA } = await makeWorkspace(t);
  await chat.init();
  const initial = chat.snapshot().workspace.layout;
  const bPane = paneByThread(initial, 'b');
  assert.ok(bPane);
  chat.focusWorkspacePane(bPane.id);
  const snapshot = chat.snapshot();
  assert.equal(snapshot.current.id, 'b');
  assert.equal(snapshot.workspace.layout.focusedPaneId, bPane.id);
  assert.equal(chat.selectedAgentId, null);

  const store = new Store(path);
  const persisted = store.getProjectLayout(projectA.id);
  assert.equal(persisted.version, 2);
  assert.equal(persisted.focusedPaneId, bPane.id);
  assert.equal(persisted.tabs, undefined);
  assert.equal(store.getMeta('current_chat'), 'b');
  store.close();

  assert.throws(() => chat.focusWorkspacePane('missing'), /Pane is unavailable\./);
});

test('openWorkspaceThread focuses existing pane or inserts new pane without duplicating', async (t) => {
  const { chat, harness, projectA, projectB } = await makeWorkspace(t);
  await chat.init();
  await chat.refresh();

  let layout = chat.snapshot().workspace.layout;
  const panesBefore = listPaneIds(layout.layout);
  const bPaneId = panesBefore.find((id) => findPane(layout.layout, id).threadId === 'b');
  chat.openWorkspaceThread('b');
  layout = chat.snapshot().workspace.layout;
  assert.equal(listPaneIds(layout.layout).length, panesBefore.length);
  assert.equal(layout.focusedPaneId, bPaneId);
  assert.equal(chat.snapshot().current.id, 'b');
  assert.equal(findPaneByThread(layout.layout, 'b').id, bPaneId);
  assert.equal(listPaneIds(layout.layout).filter((id) => findPane(layout.layout, id).threadId === 'b').length, 1);

  chat.newChat(projectA.id);
  await chat.send({ text: 'new thread d', model });
  harness.emit('turn.completed', { status: 'completed' });
  const newThreadId = chat.snapshot().current.id;
  assert.equal(['a', 'b', 'c'].includes(newThreadId), false);
  const beforeD = listPaneIds(chat.snapshot().workspace.layout.layout).length;
  chat.openWorkspaceThread(newThreadId);
  layout = chat.snapshot().workspace.layout;
  assert.equal(listPaneIds(layout.layout).length, beforeD + 1);
  const focused = findPane(layout.layout, layout.focusedPaneId);
  assert.equal(focused.threadId, newThreadId);
  assert.equal(chat.snapshot().current.id, newThreadId);

  chat.openWorkspaceThread('c');
  const switched = chat.snapshot();
  assert.equal(switched.currentProjectId, projectB.id);
  assert.equal(switched.current.id, 'c');
  assert.equal(switched.workspace.projectId, projectB.id);
  const projectBLayout = switched.workspace.layout;
  assert.equal(projectBLayout.version, 2);
  const projectBPaneIds = listPaneIds(projectBLayout.layout);
  assert.equal(projectBPaneIds.length, 1);
  assert.equal(findPane(projectBLayout.layout, projectBPaneIds[0]).threadId, 'c');
  assert.equal(projectBLayout.focusedPaneId, projectBPaneIds[0]);
  assert.equal(chat.workspaceLayouts.get(projectA.id).layout.tabs, undefined);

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

test('old stored tab layouts are rebuilt as default all-thread layouts and persisted', async (t) => {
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
  assert.equal(layout.version, 2);
  assert.equal(layout.tabs, undefined);
  const threads = listPaneIds(layout.layout)
    .map((id) => findPane(layout.layout, id).threadId)
    .sort();
  assert.deepEqual(threads, ['a', 'b']);
  assert.equal(layout.focusedPaneId, firstPaneId(layout.layout));
  const store = new Store(path);
  assert.deepEqual(store.getProjectLayout(chat.currentProjectId), layout);
  store.close();

  chat.openProject(projectB.id);
  const layoutB = chat.snapshot().workspace.layout;
  assert.equal(layoutB.version, 2);
  const paneIdsB = listPaneIds(layoutB.layout);
  assert.equal(paneIdsB.length, 1);
  assert.equal(findPane(layoutB.layout, paneIdsB[0]).threadId, 'c');
  assert.equal(layoutB.focusedPaneId, paneIdsB[0]);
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
  assert.deepEqual(
    listPaneIds(snapshot.workspace.layout.layout)
      .map((id) => findPane(snapshot.workspace.layout.layout, id).threadId)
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
  const focusedBefore = findPane(layoutBefore.layout, layoutBefore.focusedPaneId);
  assert.equal(focusedBefore.threadId, 'a');
  assert.equal(before.current.id, 'a');

  chat.splitWorkspacePane(focusedBefore.id, 'horizontal');
  let snapshot = chat.snapshot();
  let layout = snapshot.workspace.layout;
  assert.equal(snapshot.current.id, 'a');
  const newPane = findPane(layout.layout, layout.focusedPaneId);
  assert.equal(newPane.threadId, null);
  assert.notEqual(newPane.id, focusedBefore.id);
  const horizontal = parentSplit(layout.layout, newPane.id);
  assert.equal(horizontal.direction, 'horizontal');
  assert.equal(horizontal.first.id, focusedBefore.id);
  assert.equal(horizontal.second.id, newPane.id);
  assert.equal(listPaneIds(layout.layout).length, 3);

  chat.splitWorkspacePane(newPane.id, 'vertical');
  snapshot = chat.snapshot();
  layout = snapshot.workspace.layout;
  const verticalPane = findPane(layout.layout, layout.focusedPaneId);
  assert.equal(verticalPane.threadId, null);
  assert.notEqual(verticalPane.id, newPane.id);
  const vertical = parentSplit(layout.layout, verticalPane.id);
  assert.equal(vertical.direction, 'vertical');
  assert.equal(vertical.first.id, newPane.id);
  assert.equal(vertical.second.id, verticalPane.id);
  assert.equal(snapshot.current.id, 'a');

  assert.throws(() => chat.splitWorkspacePane(verticalPane.id, 'diagonal'), /Choose a valid split direction\./);
  assert.throws(() => chat.splitWorkspacePane('missing', 'horizontal'), /Pane is unavailable\./);
});

test('newThreadPane splits focused pane horizontally with a new placeholder', async (t) => {
  const { chat } = await makeWorkspace(t);
  await chat.init();
  const initial = chat.snapshot();
  const layoutBefore = initial.workspace.layout;
  const focusedBefore = findPane(layoutBefore.layout, layoutBefore.focusedPaneId);
  assert.equal(focusedBefore.threadId, 'a');

  chat.newThreadPane();
  const snapshot = chat.snapshot();
  const layout = snapshot.workspace.layout;
  const newPane = findPane(layout.layout, layout.focusedPaneId);
  assert.equal(newPane.threadId, null);
  assert.notEqual(newPane.id, focusedBefore.id);
  const split = parentSplit(layout.layout, newPane.id);
  assert.equal(split.direction, 'horizontal');
  assert.equal(split.first.id, focusedBefore.id);
  assert.equal(split.second.id, newPane.id);
  assert.equal(snapshot.current.id, 'a');
  assert.equal(listPaneIds(layout.layout).length, 3);
});

test('closePane collapses tree, updates focus/current, and resets last pane to placeholder', async (t) => {
  const { chat } = await makeWorkspace(t);
  await chat.init();
  let layout = chat.snapshot().workspace.layout;
  const bPane = paneByThread(layout, 'b');
  assert.ok(bPane);
  chat.focusWorkspacePane(bPane.id);
  assert.equal(chat.snapshot().current.id, 'b');

  chat.closeWorkspacePane(bPane.id);
  let snapshot = chat.snapshot();
  layout = snapshot.workspace.layout;
  assert.equal(listPaneIds(layout.layout).length, 1);
  assert.equal(findPane(layout.layout, layout.focusedPaneId).threadId, 'a');
  assert.equal(snapshot.current.id, 'a');

  chat.splitWorkspacePane(layout.focusedPaneId, 'horizontal');
  layout = chat.snapshot().workspace.layout;
  const placeholderPaneId = layout.focusedPaneId;
  assert.equal(findPane(layout.layout, placeholderPaneId).threadId, null);
  chat.closeWorkspacePane(placeholderPaneId);
  snapshot = chat.snapshot();
  layout = snapshot.workspace.layout;
  assert.equal(listPaneIds(layout.layout).length, 1);
  assert.equal(findPane(layout.layout, layout.focusedPaneId).threadId, 'a');
  assert.equal(snapshot.current.id, 'a');

  const lastPaneId = layout.focusedPaneId;
  chat.closeWorkspacePane(lastPaneId);
  snapshot = chat.snapshot();
  layout = snapshot.workspace.layout;
  assert.equal(layout.version, 2);
  assert.equal(layout.layout.type, 'pane');
  const fresh = findPane(layout.layout, layout.focusedPaneId);
  assert.ok(fresh);
  assert.equal(fresh.threadId, null);
  assert.notEqual(fresh.id, lastPaneId);
  assert.equal(snapshot.current.id, 'a');
  assert.throws(() => chat.closeWorkspacePane('missing'), /Pane is unavailable\./);
});

test('resetPane replaces leaf with fresh placeholder preserving position and focus', async (t) => {
  const { chat, projectA } = await makeWorkspace(t);
  await chat.init();
  let layout = chat.snapshot().workspace.layout;
  const aPane = paneByThread(layout, 'a');
  const bPane = paneByThread(layout, 'b');
  assert.ok(aPane);
  assert.ok(bPane);
  chat.focusWorkspacePane(aPane.id);
  assert.equal(chat.snapshot().current.id, 'a');

  chat.resetWorkspacePane(aPane.id);
  const snapshot = chat.snapshot();
  layout = snapshot.workspace.layout;
  assert.equal(layout.layout.type, 'split');
  assert.equal(layout.layout.second.id, bPane.id);
  assert.equal(layout.layout.second.threadId, 'b');
  assert.equal(layout.layout.first.type, 'pane');
  assert.equal(layout.layout.first.threadId, null);
  assert.notEqual(layout.layout.first.id, aPane.id);
  assert.equal(layout.focusedPaneId, layout.layout.first.id);
  assert.equal(snapshot.current.id, 'a');
  assert.equal(
    chat.records.some((record) => record.id === 'a'),
    true,
  );
  assert.equal(chat.workspaceLayouts.get(projectA.id).focusedPaneId, layout.layout.first.id);
  assert.throws(() => chat.resetWorkspacePane('missing'), /Pane is unavailable\./);
});

test('resizeSplit clamps ratio and persists across nested splits', async (t) => {
  const { chat } = await makeWorkspace(t);
  await chat.init();
  const layout = chat.snapshot().workspace.layout;
  const splitId = layout.layout.id;

  chat.resizeWorkspaceSplit(splitId, 0.01);
  assert.equal(chat.snapshot().workspace.layout.layout.ratio, 0.15);
  chat.resizeWorkspaceSplit(splitId, 0.99);
  assert.equal(chat.snapshot().workspace.layout.layout.ratio, 0.85);
  chat.resizeWorkspaceSplit(splitId, 0.4);
  assert.equal(chat.snapshot().workspace.layout.layout.ratio, 0.4);
  assert.throws(() => chat.resizeWorkspaceSplit('missing', 0.5), /Split is unavailable\./);

  chat.splitWorkspacePane(layout.focusedPaneId, 'horizontal');
  const splitLayout = chat.snapshot().workspace.layout;
  const newPaneId = splitLayout.focusedPaneId;
  const nestedSplitId = parentSplit(splitLayout.layout, newPaneId).id;
  chat.resizeWorkspaceSplit(nestedSplitId, 0.25);
  const after = chat.snapshot().workspace.layout;
  assert.equal(parentSplit(after.layout, newPaneId).ratio, 0.25);
});

test('sendNewThread validates placeholder, binds pane on success, keeps placeholder and draft on failure', async (t) => {
  const { chat, harness, projectA } = await makeWorkspace(t);
  await chat.init();
  await chat.refresh();
  chat.newThreadPane();
  let snapshot = chat.snapshot();
  const paneId = snapshot.workspace.layout.focusedPaneId;
  const recordsBefore = chat.records.map((record) => record.id);
  const currentBefore = snapshot.current.id;
  const rootsBefore = projectRootRecords(chat, projectA.id).map((record) => record.id);
  assert.equal(findPane(snapshot.workspace.layout.layout, paneId).threadId, null);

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
  assert.equal(findPane(snapshot.workspace.layout.layout, paneId).threadId, null);

  harness.state.startTurnError = new Error('boom');
  await assert.rejects(
    () => chat.sendNewThread({ projectId: projectA.id, paneId, text: 'hello draft', model }),
    /boom/,
  );
  snapshot = chat.snapshot();
  assert.equal(snapshot.workspace.layout.focusedPaneId, paneId);
  assert.equal(findPane(snapshot.workspace.layout.layout, paneId).threadId, null);
  assert.deepEqual(
    chat.records.map((record) => record.id),
    recordsBefore,
  );
  assert.equal(snapshot.current.id, currentBefore);

  harness.state.startTurnError = null;
  const result = await chat.sendNewThread({ projectId: projectA.id, paneId, text: 'hello draft', model });
  assert.equal(typeof result.chatId, 'string');
  assert.equal(rootsBefore.includes(result.chatId), false);
  snapshot = chat.snapshot();
  const layout = snapshot.workspace.layout;
  const bound = findPane(layout.layout, paneId);
  assert.equal(bound.threadId, result.chatId);
  assert.equal(layout.focusedPaneId, paneId);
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
  chat.newThreadPane();
  const paneId = chat.snapshot().workspace.layout.focusedPaneId;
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
  const layout = chat.snapshot().workspace.layout;
  assert.equal(findPane(layout.layout, paneId).threadId, result.chatId);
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
  assert.equal(
    chat.records.some((record) => record.id === 'b'),
    false,
  );
  assert.equal(listPaneIds(layout.layout).length, 1);
  assert.equal(findPane(layout.layout, layout.focusedPaneId).threadId, 'a');
  assert.equal(snapshot.current.id, 'a');
  let store = new Store(path);
  assert.deepEqual(store.getProjectLayout(projectA.id), layout);
  assert.equal(store.getMeta('current_chat'), 'a');
  store.close();

  const aPaneId = layout.focusedPaneId;
  chat.remove('a');
  snapshot = chat.snapshot();
  layout = snapshot.workspace.layout;
  const fresh = findPane(layout.layout, layout.focusedPaneId);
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
  assert.equal(findPaneByThread(projectBLayout.layout, 'c').threadId, 'c');
  chat.openProject(projectA.id);
  chat.remove('c');
  store = new Store(path);
  const persistedB = store.getProjectLayout(projectB.id);
  store.close();
  assert.equal(findPaneByThread(persistedB.layout, 'c'), null);
  const persistedPane = findPane(persistedB.layout, persistedB.focusedPaneId);
  assert.ok(persistedPane);
  assert.equal(persistedPane.threadId, null);
});

test('removeChat prefers layout focused thread over a more recently updated thread', async (t) => {
  const { chat, path, projectA } = await makeWorkspace(t, {
    beforeClose(store, seeded) {
      store.saveChat({
        id: 'd',
        projectId: seeded.projectA.id,
        directory: seeded.projectA.workspaceRoot,
        title: 'Thread D',
        updated: 90,
        created: 15,
        session: 'd-session',
        selection: model,
      });
    },
  });
  await chat.init();
  let layout = chat.snapshot().workspace.layout;
  assert.deepEqual(
    projectRootRecords(chat, projectA.id).map((record) => record.id),
    ['a', 'd', 'b'],
  );
  assert.equal(layoutFocusedThreadId(chat, projectA.id), 'a');
  const bPane = paneByThread(layout, 'b');
  assert.ok(bPane);
  chat.focusWorkspacePane(bPane.id);
  assert.equal(chat.snapshot().current.id, 'b');

  chat.remove('b');
  const snapshot = chat.snapshot();
  layout = snapshot.workspace.layout;
  assert.equal(chat.records.find((record) => record.id === 'd').updated, 90);
  assert.equal(findPane(layout.layout, layout.focusedPaneId).threadId, 'a');
  assert.equal(snapshot.current.id, 'a');
  const store = new Store(path);
  assert.equal(store.getMeta('current_chat'), 'a');
  store.close();
});

test('removeChat clears queueEdit targeting the deleted thread', async (t) => {
  const { chat } = await makeWorkspace(t);
  await chat.init();
  chat.snapshot();
  const b = chat.records.find((record) => record.id === 'b');
  b.queue = [{ id: 'queued-b', text: 'queued work', attachments: [], selection: model, created: 1 }];
  chat.beginQueuedEdit('queued-b', 'b');
  assert.deepEqual(chat.queueEdit, { chatId: 'b', id: 'queued-b' });

  chat.remove('b');
  assert.equal(chat.queueEdit, null);
});

test('layout persists across reopen after structural mutations', async (t) => {
  const { chat, path, dir, projectA } = await makeWorkspace(t);
  await chat.init();
  const initial = chat.snapshot().workspace.layout;
  chat.splitWorkspacePane(initial.focusedPaneId, 'vertical');
  let layout = chat.snapshot().workspace.layout;
  const newPaneId = layout.focusedPaneId;
  const nestedSplit = parentSplit(layout.layout, newPaneId);
  chat.resizeWorkspaceSplit(nestedSplit.id, 0.3);
  chat.newThreadPane();
  const beforeClose = chat.snapshot().workspace.layout;
  chat.close();

  const reopened = new Chat(makeHarness().adapter, path, dir);
  t.after(() => reopened.close());
  await reopened.init();
  reopened.openProject(projectA.id);
  const after = reopened.snapshot().workspace.layout;
  assert.deepEqual(after, beforeClose);
  assert.equal(splitById(after.layout, nestedSplit.id).ratio, 0.3);
  const store = new Store(path);
  assert.deepEqual(store.getProjectLayout(projectA.id), beforeClose);
  store.close();
});

test('splitWorkspacePane seeds the new placeholder with the origin thread selection', async (t) => {
  const { chat, path, projectA } = await makeWorkspace(t);
  await chat.init();
  const before = chat.snapshot().workspace.layout;
  const aPane = paneByThread(before, 'a');
  chat.records.find((record) => record.id === 'a').selection = {
    instanceId: 'opencode',
    providerID: 'test',
    id: 'demo',
    variant: 'high',
  };

  chat.splitWorkspacePane(aPane.id, 'horizontal');
  const layout = chat.snapshot().workspace.layout;
  const child = findPane(layout.layout, layout.focusedPaneId);
  assert.equal(child.threadId, null);
  assert.deepEqual(child.selection, {
    instanceId: 'opencode',
    providerID: 'test',
    id: 'demo',
    variant: 'high',
  });

  const store = new Store(path);
  const persisted = findPane(store.getProjectLayout(projectA.id).layout, child.id);
  assert.deepEqual(persisted.selection, child.selection);
  store.close();
});

test('splitWorkspacePane copies placeholder selection and leaves unseeded placeholders unset', async (t) => {
  const { chat } = await makeWorkspace(t);
  await chat.init();
  const aPane = paneByThread(chat.snapshot().workspace.layout, 'a');
  const expectedA = normalizePaneSelection(chat.records.find((record) => record.id === 'a').selection);

  chat.splitWorkspacePane(aPane.id, 'vertical');
  let layout = chat.snapshot().workspace.layout;
  const seeded = findPane(layout.layout, layout.focusedPaneId);
  assert.equal(seeded.threadId, null);
  assert.deepEqual(seeded.selection, expectedA);

  chat.splitWorkspacePane(seeded.id, 'horizontal');
  layout = chat.snapshot().workspace.layout;
  const grandchild = findPane(layout.layout, layout.focusedPaneId);
  assert.deepEqual(grandchild.selection, seeded.selection);

  chat.newThreadPane();
  layout = chat.snapshot().workspace.layout;
  const fresh = findPane(layout.layout, layout.focusedPaneId);
  assert.equal(fresh.selection, undefined);
  chat.splitWorkspacePane(fresh.id, 'horizontal');
  layout = chat.snapshot().workspace.layout;
  const freshChild = findPane(layout.layout, layout.focusedPaneId);
  assert.equal(freshChild.selection, undefined);
});

test('setWorkspacePaneSelection validates, persists, and rejects non-placeholder panes', async (t) => {
  const { chat, path, projectA } = await makeWorkspace(t);
  await chat.init();
  await chat.refresh();
  chat.newThreadPane();
  const paneId = chat.snapshot().workspace.layout.focusedPaneId;

  chat.setWorkspacePaneSelection(paneId, { providerID: 'test', id: 'demo', variant: 'high' });
  const selected = findPane(chat.snapshot().workspace.layout.layout, paneId).selection;
  assert.deepEqual(selected, {
    instanceId: 'opencode',
    providerID: 'test',
    id: 'demo',
    variant: 'high',
  });

  assert.throws(
    () => chat.setWorkspacePaneSelection(paneId, { providerID: 'test', id: 'demo', variant: 'nope' }),
    /This effort is unavailable\./,
  );
  assert.equal(findPane(chat.snapshot().workspace.layout.layout, paneId).selection.variant, 'high');
  assert.throws(
    () => chat.setWorkspacePaneSelection(paneId, { providerID: 'test', id: 'missing' }),
    /Choose an available model\./,
  );

  const aPane = paneByThread(chat.snapshot().workspace.layout, 'a');
  assert.throws(
    () => chat.setWorkspacePaneSelection(aPane.id, { providerID: 'test', id: 'demo' }),
    /Pane is unavailable\./,
  );
  assert.throws(
    () => chat.setWorkspacePaneSelection('missing-pane', { providerID: 'test', id: 'demo' }),
    /Pane is unavailable\./,
  );

  const store = new Store(path);
  const persisted = findPane(store.getProjectLayout(projectA.id).layout, paneId);
  assert.equal(persisted.selection.variant, 'high');
  store.close();
});
