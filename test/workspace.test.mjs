import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Chat } from '../src/engine/chat/index.mjs';
import { Store } from '../src/engine/storage/index.mjs';
import { GRID_MODE_KEY, parseGridMode } from '../src/renderer/lib/gridPreferences.js';
import { orderWorkspaceThreads } from '../src/renderer/lib/workspaceThreads.js';

const model = { providerID: 'test', id: 'demo' };

function makeHarness() {
  const listeners = new Set();
  const calls = { prompts: [], creates: [], stops: [], selects: [], permissions: [] };
  const adapter = {
    async catalog() {
      return { version: '2.6.4', models: [{ ...model, variants: ['high'], images: true }] };
    },
    async connectEvents(fn) {
      listeners.add(fn);
      return { close: () => listeners.delete(fn) };
    },
    async create(...args) {
      calls.creates.push(args);
      return `native-${calls.creates.length}`;
    },
    async select(...args) {
      calls.selects.push(args);
    },
    async setPermissions(...args) {
      calls.permissions.push(args);
    },
    async active() {
      return false;
    },
    async prompt(...args) {
      calls.prompts.push(args);
      return { data: { id: `msg_${calls.prompts.length}` } };
    },
    async steer() {},
    async cancelInbox() {},
    async remove() {},
    async stop(...args) {
      calls.stops.push(args);
    },
    async compact() {},
    async reply() {},
    async session() {
      return {};
    },
  };
  return {
    adapter,
    calls,
    emit(type, data = {}, id = crypto.randomUUID()) {
      for (const listener of [...listeners]) listener({ type, id, data });
    },
  };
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
  store.saveChat({
    id: 'agent-a',
    parentId: 'root-a',
    projectId: projectA.id,
    directory: rootA,
    title: 'Inspect tests',
    updated: 25,
    created: 25,
    session: 'agent-a-session',
    selection: model,
  });
  store.setCurrent('root-a');
  store.setCurrentProject(projectA.id);
  store.close();
  return { projectA, projectB };
}

test('workspace snapshot previews current project roots and draft with live activity', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-workspace-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { projectA, projectB } = seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'Fix the parser', model });
  harness.emit('session.text.delta', {
    sessionID: 'root-a-session',
    assistantMessageID: 'a1',
    ordinal: 0,
    delta: 'Working on parser tests',
  });
  harness.emit('session.tool.input.started', {
    sessionID: 'root-a-session',
    id: 'call_1',
    name: 'bash',
  });
  harness.emit('permission.asked', {
    sessionID: 'root-a-session',
    id: 'perm-1',
    action: 'bash',
    resources: ['npm test'],
  });
  chat.newChat(projectA.id);

  let snapshot = chat.snapshot();
  assert.equal(snapshot.workspace.projectId, projectA.id);
  const ids = snapshot.workspace.threads.map((thread) => thread.id).sort();
  assert.deepEqual(ids, ['root-a', 'root-b', snapshot.current.id].sort());
  assert.equal(
    snapshot.workspace.threads.some((thread) => thread.id === 'root-other'),
    false,
  );
  assert.equal(
    snapshot.workspace.threads.some((thread) => thread.id === 'agent-a'),
    false,
  );
  const rootA = snapshot.workspace.threads.find((thread) => thread.id === 'root-a');
  assert.equal(rootA.status, 'waiting');
  assert.equal(rootA.busy, true);
  assert.equal(rootA.task, 'Fix the parser');
  assert.equal(rootA.queueLength, 0);
  assert.equal(
    rootA.activity.some((entry) => entry.kind === 'text' && entry.text.includes('Working on parser tests')),
    true,
  );
  assert.equal(
    rootA.activity.some((entry) => entry.kind === 'tool' && entry.name === 'bash' && entry.status === 'running'),
    true,
  );
  assert.equal(
    rootA.activity.some((entry) => entry.kind === 'permission' && entry.status === 'pending'),
    true,
  );
  assert.deepEqual(
    rootA.agents.map((agent) => [agent.id, agent.title]),
    [['agent-a', 'Inspect tests']],
  );
  const rootB = snapshot.workspace.threads.find((thread) => thread.id === 'root-b');
  assert.equal(rootB.status, 'idle');
  assert.equal(rootB.busy, false);
  assert.deepEqual(rootB.activity, []);
  const draft = snapshot.workspace.threads.find((thread) => thread.isDraft);
  assert.ok(draft);
  assert.equal(draft.status, 'draft');
  assert.equal(draft.busy, false);
  chat.open('root-other');
  snapshot = chat.snapshot();
  assert.equal(snapshot.workspace.projectId, projectB.id);
  assert.deepEqual(
    snapshot.workspace.threads.map((thread) => thread.id),
    ['root-other'],
  );
  chat.close();
});

test('grid preference and workspace thread ordering helpers stay pure', () => {
  assert.equal(GRID_MODE_KEY, 'golemcode:grid-mode');
  assert.equal(parseGridMode(true), true);
  assert.equal(parseGridMode('true'), true);
  assert.equal(parseGridMode('false'), false);
  assert.equal(parseGridMode(null), false);
  const threads = [{ id: 'root-b' }, { id: 'draft' }, { id: 'root-a' }];
  assert.deepEqual(
    orderWorkspaceThreads(threads, ['root-a', 'draft', 'missing', 'root-a']).map((thread) => thread.id),
    ['root-a', 'draft', 'root-b'],
  );
  assert.deepEqual(
    orderWorkspaceThreads(threads, []).map((thread) => thread.id),
    ['root-b', 'draft', 'root-a'],
  );
  assert.deepEqual(
    threads.map((thread) => thread.id),
    ['root-b', 'draft', 'root-a'],
  );
});
