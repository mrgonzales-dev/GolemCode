import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Chat } from '../src/engine/chat/index.mjs';
import { withRuntimeInstructions } from '../src/engine/chat/runtimeInstructions.mjs';
import { Store } from '../src/engine/storage/index.mjs';
import { GRID_MODE_KEY, parseGridMode } from '../src/renderer/lib/gridPreferences.js';
import { buildProjectSidebar } from '../src/renderer/lib/projectSidebar.js';
import { orderWorkspaceThreads } from '../src/renderer/lib/workspaceThreads.js';
import { createProviderHarness } from './helpers/providerHarness.mjs';

const model = { providerID: 'test', id: 'demo' };

function makeHarness(options = {}) {
  const harness = createProviderHarness({
    models: [{ ...model, variants: ['high'], images: true }],
    ...options,
  });
  return { ...harness, adapter: harness.registry };
}

function seedWorkspace(path, dir, options = {}) {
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
  for (const [index, turn] of (options.rootTurns ?? []).entries()) store.saveTurn('root-a', turn, index);
  for (const [index, turn] of (options.agentTurns ?? []).entries()) store.saveTurn('agent-a', turn, index);
  store.setCurrent('root-a');
  store.setCurrentProject(projectA.id);
  store.close();
  return { projectA, projectB };
}

test('workspace snapshot previews current project roots with live activity', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-workspace-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { projectA, projectB } = seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'Fix the parser', model });
  harness.emit('text.delta', { textId: 'a1:0', delta: 'Working on parser tests' });
  harness.emit('tool.started', { toolId: 'tool:root-a-session:call_1', name: 'bash' });
  harness.emit('permission.requested', { request: { id: 'perm-1', name: 'bash', resources: ['npm test'], save: [] } });
  chat.newChat(projectA.id);

  let snapshot = chat.snapshot();
  assert.equal(snapshot.workspace.projectId, projectA.id);
  const ids = snapshot.workspace.threads.map((thread) => thread.id).sort();
  assert.deepEqual(ids, ['root-a', 'root-b']);
  assert.equal(
    snapshot.workspace.threads.some((thread) => thread.isDraft),
    false,
  );
  assert.equal(
    snapshot.workspace.threads.some((thread) => thread.id === 'root-other'),
    false,
  );
  assert.equal(
    snapshot.workspace.threads.some((thread) => thread.id === 'agent-a'),
    false,
  );
  const rootA = snapshot.workspace.threads.find((thread) => thread.id === 'root-a');
  chat.records.find((record) => record.id === 'root-a').summary = 'Fixing the parser tests.';
  snapshot = chat.snapshot();
  assert.equal(snapshot.workspace.threads.find((thread) => thread.id === 'root-a').summary, 'Fixing the parser tests.');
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
  chat.open('root-other');
  snapshot = chat.snapshot();
  assert.equal(snapshot.workspace.projectId, projectB.id);
  assert.deepEqual(
    snapshot.workspace.threads.map((thread) => thread.id),
    ['root-other'],
  );
  chat.close();
});

test('workspace snapshot includes full live threads for every project root', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-workspace-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, {
    rootTurns: [
      {
        id: 'hello-turn',
        text: 'hello',
        attachments: [],
        status: 'completed',
        model: 'Demo',
        created: 1,
        finished: 2,
        items: [{ id: 'hello-text', kind: 'text', text: 'hello', status: 'completed' }],
      },
    ],
  });
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();

  const snapshot = chat.snapshot();
  assert.deepEqual(snapshot.workspace.threads.map((thread) => thread.id).sort(), ['root-a', 'root-b']);
  const rootA = snapshot.workspace.threads.find((thread) => thread.id === 'root-a');
  assert.equal(Array.isArray(rootA.turns), true);
  assert.equal(rootA.turns.length, 1);
  assert.equal(rootA.turns[0].text, 'hello');
  assert.equal(
    rootA.turns[0].items.some((item) => item.kind === 'text' && item.text === 'hello'),
    true,
  );
  assert.equal(typeof rootA.canSteer, 'boolean');
  assert.equal(rootA.resuming, false);
  assert.equal(rootA.compactionState, null);
  assert.equal(rootA.session, 'root-a-session');
  assert.deepEqual(rootA.selection, model);
  assert.equal(rootA.queueHeld, false);
  assert.deepEqual(rootA.queue, []);

  const rootB = snapshot.workspace.threads.find((thread) => thread.id === 'root-b');
  assert.equal(Array.isArray(rootB.turns), true);
  assert.equal(rootB.turns.length, 0);
  assert.equal(rootB.canSteer, false);
  assert.equal(rootB.resuming, false);
  assert.equal(rootB.compactionState, null);
  assert.equal(rootB.session, 'root-b-session');
  assert.equal(
    snapshot.workspace.threads.some((thread) => thread.id === 'agent-a'),
    false,
  );
});

test('workspace snapshot shows a draft only for projects without sessions', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-workspace-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const { projectB } = seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();

  chat.newChat(projectB.id);
  let snapshot = chat.snapshot();
  assert.equal(
    snapshot.workspace.threads.some((thread) => thread.isDraft),
    false,
  );
  assert.deepEqual(
    snapshot.workspace.threads.map((thread) => thread.id),
    ['root-other'],
  );

  const emptyRoot = join(dir, 'empty');
  await mkdir(emptyRoot);
  const empty = chat.createProject({ workspaceRoot: emptyRoot }).project;
  chat.newChat(empty.id);
  snapshot = chat.snapshot();
  const draft = snapshot.workspace.threads.find((thread) => thread.isDraft);
  assert.ok(draft);
  assert.equal(draft.status, 'draft');
  assert.equal(draft.busy, false);
  assert.equal(snapshot.workspace.threads.length, 1);
  chat.close();
});

test('workspace snapshot rolls up completed file changes and updates live', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-workspace-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const rootTurn = {
    id: 'seed-root-turn',
    text: 'edit root',
    attachments: [],
    status: 'completed',
    model: 'Demo',
    created: 1,
    finished: 2,
    items: [
      {
        id: 'tool-root',
        kind: 'tool',
        name: 'edit',
        status: 'completed',
        fileChanges: [{ path: 'src/app.js', additions: 2, deletions: 1 }],
      },
    ],
  };
  const agentTurn = {
    id: 'seed-agent-turn',
    text: 'edit agent',
    attachments: [],
    status: 'completed',
    model: 'Demo',
    created: 1,
    finished: 2,
    items: [
      {
        id: 'tool-agent',
        kind: 'tool',
        name: 'edit',
        status: 'completed',
        fileChanges: [
          { path: '.\\src\\app.js', additions: 3, deletions: 2 },
          { path: 'agent-only.js', additions: 1, deletions: 1 },
        ],
      },
      {
        id: 'tool-agent-failed',
        kind: 'tool',
        name: 'edit',
        status: 'failed',
        fileChanges: [{ path: 'failed.js', additions: 99, deletions: 99 }],
      },
    ],
  };
  seedWorkspace(path, dir, { rootTurns: [rootTurn], agentTurns: [agentTurn] });
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();

  let snapshot = chat.snapshot();
  assert.deepEqual(snapshot.workspace.threads.find((thread) => thread.id === 'root-a').changes, {
    files: 2,
    additions: 6,
    deletions: 4,
  });
  assert.deepEqual(snapshot.workspace.threads.find((thread) => thread.id === 'root-b').changes, {
    files: 0,
    additions: 0,
    deletions: 0,
  });

  await chat.send({ text: 'live edit', model });
  harness.emit('tool.started', { toolId: 'tool:root-a-session:call_live', name: 'edit' });
  harness.emit('tool.completed', {
    toolId: 'tool:root-a-session:call_live',
    metadata: {
      files: [{ file: 'src/live.js', additions: 4, deletions: 2, patch: '@@ -1 +1 @@\n-a\n+b\n' }],
    },
  });
  snapshot = chat.snapshot();
  assert.deepEqual(snapshot.workspace.threads.find((thread) => thread.id === 'root-a').changes, {
    files: 3,
    additions: 10,
    deletions: 6,
  });

  harness.emit('tool.started', { toolId: 'tool:root-a-session:call_live2', name: 'edit' });
  harness.emit('tool.completed', {
    toolId: 'tool:root-a-session:call_live2',
    metadata: { files: [{ file: 'src/live.js', additions: 1, deletions: 0 }] },
  });
  harness.emit('tool.started', { toolId: 'tool:root-a-session:call_failed', name: 'edit' });
  harness.emit('tool.failed', {
    toolId: 'tool:root-a-session:call_failed',
    error: { message: 'nope' },
    metadata: { files: [{ file: 'src/fail.js', additions: 9, deletions: 9 }] },
  });
  snapshot = chat.snapshot();
  assert.deepEqual(snapshot.workspace.threads.find((thread) => thread.id === 'root-a').changes, {
    files: 3,
    additions: 11,
    deletions: 6,
  });
});

test('starting and finishing turns keeps history and workspace thread order stable', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-workspace-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();

  chat.open('root-b');
  await chat.send({ text: 'follow up in older chat', model });
  harness.emit('turn.completed', { status: 'completed' });

  let snapshot = chat.snapshot();
  assert.deepEqual(
    snapshot.history.map((entry) => entry.id),
    ['root-other', 'root-a', 'root-b'],
  );
  assert.deepEqual(
    snapshot.workspace.threads.map((thread) => thread.id),
    ['root-a', 'root-b'],
  );
  assert.equal(snapshot.workspace.threads.find((thread) => thread.id === 'root-b').status, 'idle');

  chat.open(null);
  await chat.send({ text: 'new chat first turn', model });
  harness.emit('turn.completed', { status: 'completed' });
  snapshot = chat.snapshot();
  const newId = snapshot.current.id;
  assert.deepEqual(
    snapshot.history.map((entry) => entry.id),
    [newId, 'root-other', 'root-a', 'root-b'],
  );
  assert.deepEqual(
    snapshot.workspace.threads.map((thread) => thread.id),
    [newId, 'root-a', 'root-b'],
  );

  chat.open('root-a');
  await chat.send({ text: 'older chat second turn', model });
  harness.emit('turn.completed', { status: 'completed' });
  snapshot = chat.snapshot();
  assert.deepEqual(
    snapshot.history.map((entry) => entry.id),
    [newId, 'root-other', 'root-a', 'root-b'],
  );
  assert.deepEqual(
    snapshot.workspace.threads.map((thread) => thread.id),
    [newId, 'root-a', 'root-b'],
  );
});

test('workspace snapshot includes thread selection and summaryUpdated', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-workspace-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();

  const rootA = chat.records.find((record) => record.id === 'root-a');
  rootA.summary = 'Parser summary';
  rootA.summaryUpdated = 1234;
  const snapshot = chat.snapshot();
  const threadA = snapshot.workspace.threads.find((thread) => thread.id === 'root-a');
  const threadB = snapshot.workspace.threads.find((thread) => thread.id === 'root-b');
  assert.deepEqual(threadA.selection, model);
  assert.equal(threadA.summaryUpdated, 1234);
  assert.equal(threadB.summaryUpdated, null);
});

test('send with chatId targets a non-current root without changing current', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-workspace-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();

  const result = await chat.send({ text: 'Follow up on docs', model, chatId: 'root-b' });
  assert.deepEqual(result, { sent: true });
  assert.equal(chat.current.id, 'root-a');
  assert.equal(chat.selectedAgentId, null);
  assert.ok(
    harness.calls.startTurn.some((input) => input.threadId === 'root-b' && input.nativeThreadId === 'root-b-session'),
  );

  const snapshot = chat.snapshot();
  assert.equal(chat.current.id, 'root-a');
  const rootB = snapshot.workspace.threads.find((thread) => thread.id === 'root-b');
  const rootA = snapshot.workspace.threads.find((thread) => thread.id === 'root-a');
  assert.equal(rootB.turns.length, 1);
  assert.equal(rootB.turns[0].text, 'Follow up on docs');
  assert.equal(rootB.busy, true);
  assert.equal(rootB.status, 'running');
  assert.equal(rootB.task, 'Follow up on docs');
  assert.equal(rootA.busy, false);
  assert.equal(rootA.status, 'idle');
});

test('send with chatId queues on the busy target, not the active thread', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-workspace-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();

  await chat.send({ text: 'root a', model });
  await chat.send({ text: 'b one', model, chatId: 'root-b' });
  const queued = await chat.send({ text: 'b two', model, chatId: 'root-b', mode: 'auto' });
  assert.equal(queued.queued, true);
  assert.equal(typeof queued.id, 'string');
  assert.equal(chat.records.find((record) => record.id === 'root-b').queue.length, 1);
  assert.equal(chat.records.find((record) => record.id === 'root-a').queue.length, 0);
});

test('send with chatId and steer mode steers a busy target instead of queueing', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-workspace-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();

  await chat.send({ text: 'b one', model, chatId: 'root-b' });
  const steered = await chat.send({ text: 'steer b now', model, chatId: 'root-b', mode: 'steer' });
  assert.equal(steered.steered, true);
  assert.equal(harness.calls.steer.length, 1);
  assert.equal(harness.calls.steer[0].threadId, 'root-b');
  assert.equal(harness.calls.steer[0].nativeThreadId, 'root-b-session');
  assert.equal(harness.calls.steer[0].message.text, withRuntimeInstructions('steer b now'));
  assert.equal(chat.records.find((record) => record.id === 'root-b').queue.length, 0);
});

test('send rejects unknown and agent chatIds', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-workspace-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();

  await assert.rejects(() => chat.send({ text: 'x', model, chatId: 'missing' }), /Chat is unavailable\./);
  await assert.rejects(() => chat.send({ text: 'x', model, chatId: 'agent-a' }), /Chat is unavailable\./);
});

test('send with chatId promotes a draft node', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-workspace-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();

  const emptyRoot = join(dir, 'fresh');
  await mkdir(emptyRoot);
  const empty = chat.createProject({ workspaceRoot: emptyRoot }).project;
  chat.newChat(empty.id);
  await chat.refresh();
  const draft = chat.snapshot().workspace.threads[0];
  assert.equal(draft.isDraft, true);

  await chat.send({ text: 'Draft task', model, chatId: draft.id });
  const snapshot = chat.snapshot();
  assert.equal(
    snapshot.workspace.threads.some((thread) => thread.id === draft.id && thread.isDraft === false),
    true,
  );
  assert.equal(
    snapshot.drafts.every((entry) => entry.id !== draft.id),
    true,
  );
});

test('workspace card order follows stable sidebar order when a thread finishes', () => {
  const projects = [{ id: 'p1', title: 'Alpha', created: 1, updated: 1 }];
  const history = [
    { id: 'older', projectId: 'p1', title: 'Older', created: 10, updated: 999, busy: true },
    { id: 'newer', projectId: 'p1', title: 'Newer', created: 20, updated: 20, busy: false },
  ];
  const sidebarOrder = (rows) => {
    const group = buildProjectSidebar({ projects, history: rows }).projects.find((entry) => entry.project.id === 'p1');
    return group.chats.map((chat) => chat.id);
  };
  const threads = [
    { id: 'older', status: 'running', busy: true, updated: 999 },
    { id: 'newer', status: 'idle', busy: false, updated: 20 },
  ];
  const before = orderWorkspaceThreads(threads, sidebarOrder(history));
  assert.deepEqual(
    before.map((thread) => thread.id),
    ['newer', 'older'],
  );
  const finished = threads.map((thread) =>
    thread.id === 'older' ? { ...thread, status: 'idle', busy: false, updated: 5000 } : thread,
  );
  const after = orderWorkspaceThreads(
    finished,
    sidebarOrder(history.map((chat) => (chat.id === 'older' ? { ...chat, busy: false, updated: 5000 } : chat))),
  );
  assert.deepEqual(
    after.map((thread) => thread.id),
    ['newer', 'older'],
  );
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

test('workspaceChangeDetails returns grouped root and agent diffs and rejects invalid ids', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-workspace-changes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const rootTurn = {
    id: 'root-turn',
    text: 'edit root',
    attachments: [],
    status: 'completed',
    model: 'Demo',
    created: 1,
    finished: 2,
    items: [
      {
        id: 'tool-root',
        kind: 'tool',
        name: 'edit',
        status: 'completed',
        fileChanges: [{ path: 'src/app.js', additions: 2, deletions: 1, patch: '@@ -1 +1 @@\n-old\n+new\n' }],
      },
    ],
  };
  const agentTurn = {
    id: 'agent-turn',
    text: 'edit agent',
    attachments: [],
    status: 'completed',
    model: 'Demo',
    created: 1,
    finished: 2,
    items: [
      {
        id: 'tool-agent',
        kind: 'tool',
        name: 'edit',
        status: 'completed',
        fileChanges: [
          { path: '.\\src\\app.js', additions: 3, deletions: 2, patch: '@@ -1 +1 @@\n-a\n+b\n' },
          { path: 'agent-only.js', additions: 1, deletions: 1 },
        ],
      },
    ],
  };
  seedWorkspace(path, dir, { rootTurns: [rootTurn], agentTurns: [agentTurn] });
  const chat = new Chat(makeHarness().adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();

  const details = chat.workspaceChangeDetails('root-a');
  assert.equal(details.threadId, 'root-a');
  assert.equal(details.title, 'Parser work');
  assert.deepEqual(details.totals, { files: 2, additions: 6, deletions: 4 });
  assert.deepEqual(
    details.files.map((file) => file.key),
    ['agent-only.js', 'src/app.js'],
  );
  const shared = details.files[1];
  assert.deepEqual(
    shared.changes.map((change) => [change.sourceKind, change.sourceTitle, change.sourceId]),
    [
      ['thread', 'Main thread', 'root-a'],
      ['agent', 'Inspect tests', 'agent-a'],
    ],
  );
  assert.equal(shared.changes[1].lines[2].text, 'b');
  assert.deepEqual(chat.snapshot().workspace.threads.find((thread) => thread.id === 'root-a').changes, details.totals);
  assert.throws(() => chat.workspaceChangeDetails('agent-a'), /Thread not found\./);
  assert.throws(() => chat.workspaceChangeDetails('missing'), /Thread not found\./);
  assert.throws(() => chat.workspaceChangeDetails(null), /Thread not found\./);

  chat.newChat();
  const draftId = chat.current.id;
  const draftDetails = chat.workspaceChangeDetails(draftId);
  assert.equal(draftDetails.threadId, draftId);
  assert.equal(draftDetails.title, 'New chat');
  assert.deepEqual(draftDetails.files, []);
  assert.deepEqual(draftDetails.totals, { files: 0, additions: 0, deletions: 0 });
});

test('workspace threads expose one unified update loading and context flag', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-workspace-update-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, {
    rootTurns: [
      {
        id: 'root-turn',
        text: 'Fix the parser',
        attachments: [],
        status: 'completed',
        model: 'Demo',
        created: 1,
        finished: 2,
        items: [{ id: 'text', kind: 'text', text: 'Parser fixed.' }],
      },
    ],
  });
  const harness = makeHarness();
  let resolveText;
  harness.provider.generateText = () =>
    new Promise((resolve) => {
      resolveText = resolve;
    });
  const chat = new Chat(harness.adapter, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();

  const outcome = chat.requestThreadSummaryUpdate('root-a');
  assert.equal(outcome.status, 'started');
  const snapshot = chat.snapshot();
  const loading = snapshot.workspace.threads.find((thread) => thread.id === 'root-a');
  assert.equal(loading.summaryRegenerating, true);
  assert.equal(loading.summaryHasContext, true);
  assert.equal('titleRegenerating' in loading, false);
  assert.equal('titleHasContext' in loading, false);
  assert.equal(snapshot.history.find((entry) => entry.id === 'root-a').summaryRegenerating, true);
  assert.equal('titleRegenerating' in snapshot.history.find((entry) => entry.id === 'root-a'), false);

  for (let index = 0; index < 100 && typeof resolveText !== 'function'; index += 1) {
    await new Promise((resolveTick) => setTimeout(resolveTick, 0));
  }
  resolveText(JSON.stringify({ summary: 'Parser tests are fixed.', title: 'Parser fix' }));
  for (
    let index = 0;
    index < 100 && chat.snapshot().workspace.threads.find((thread) => thread.id === 'root-a').summaryRegenerating;
    index += 1
  ) {
    await new Promise((resolveTick) => setTimeout(resolveTick, 0));
  }
  const done = chat.snapshot().workspace.threads.find((thread) => thread.id === 'root-a');
  assert.equal(done.summaryRegenerating, false);
  assert.equal(done.title, 'Parser fix');
  assert.equal(done.summary, 'Parser tests are fixed.');
});
