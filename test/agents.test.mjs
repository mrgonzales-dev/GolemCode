import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Chat, CLOSE_INTERRUPTION, CONTINUATION_PROMPT } from '../src/engine/chat/index.mjs';
import { Store } from '../src/engine/storage/index.mjs';

const model = { providerID: 'test', id: 'demo' };

async function settleUntil(predicate) {
  for (let index = 0; index < 400 && !predicate(); index += 1) {
    await new Promise((resolveTick) => setTimeout(resolveTick, 0));
  }
}

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'golem-agents-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function makeHarness(options = {}) {
  const listeners = new Set();
  const calls = {
    catalog: 0,
    creates: [],
    prompts: [],
    selects: [],
    permissions: [],
    active: 0,
    stops: [],
    steers: [],
    cancels: [],
    compacts: [],
    replies: [],
  };
  const parents = options.sessionParents ?? {};
  const adapter = {
    async catalog() {
      calls.catalog += 1;
      return { version: '2.6.4', models: [model] };
    },
    async connectEvents(fn) {
      listeners.add(fn);
      return {
        close() {
          listeners.delete(fn);
        },
      };
    },
    async create(...args) {
      calls.creates.push(args);
      return options.createResult?.(args, calls) ?? `native-${calls.creates.length}`;
    },
    async select(...args) {
      calls.selects.push(args);
    },
    async setPermissions(...args) {
      calls.permissions.push(args);
    },
    async active() {
      calls.active += 1;
      return options.active?.(calls) ?? false;
    },
    async prompt(...args) {
      calls.prompts.push(args);
      const admitted = options.promptResult?.(args, calls) ?? { data: { id: `msg_${calls.prompts.length}` } };
      return admitted;
    },
    async steer(...args) {
      calls.steers.push(args);
    },
    async cancelInbox(...args) {
      calls.cancels.push(args);
    },
    async reply(...args) {
      calls.replies.push(args);
    },
    async stop(...args) {
      calls.stops.push(args);
    },
    async compact(...args) {
      calls.compacts.push(args);
    },
    async session(id) {
      return { parentID: parents[id] ?? undefined };
    },
  };
  return {
    adapter,
    calls,
    emit(type, data = {}, id = crypto.randomUUID()) {
      for (const listener of [...listeners]) listener({ type, id, data });
    },
    listeners,
  };
}

function seedWorkspace(path, dir, agents = []) {
  const root = resolve(dir);
  const store = new Store(path);
  const project = {
    id: crypto.randomUUID(),
    title: 'Work',
    workspaceRoot: root,
    created: 1,
    updated: 1,
  };
  store.saveProject(project);
  store.saveChat({
    id: 'root',
    projectId: project.id,
    directory: root,
    title: 'Main thread',
    updated: 10,
    created: 10,
    session: 'root-session',
  });
  for (const agent of agents) {
    store.saveChat({
      id: agent.id,
      parentId: agent.parentId ?? 'root',
      projectId: project.id,
      directory: root,
      title: agent.title ?? 'Agent task',
      updated: agent.updated ?? 20,
      created: agent.created ?? 20,
      session: agent.session,
      selection: agent.selection ?? model,
      permission: agent.permission,
    });
    for (const [index, turn] of (agent.turns ?? []).entries()) store.saveTurn(agent.id, turn, index);
  }
  store.setCurrent('root');
  store.setCurrentProject(project.id);
  store.close();
  return { project, root };
}

test('hydrates agents separately from sidebar history and resolves active selection', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  const { project } = seedWorkspace(path, dir, [
    {
      id: 'agent-1',
      title: 'Inspect tests',
      session: 'agent-session-1',
      created: 20,
      updated: 25,
      selection: { providerID: 'test', id: 'demo', variant: 'high' },
    },
    {
      id: 'agent-2',
      title: 'Check docs',
      session: 'agent-session-2',
      created: 30,
      updated: 31,
    },
  ]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();

  let snapshot = chat.snapshot();
  assert.deepEqual(
    snapshot.history.map((record) => record.id),
    ['root'],
  );
  assert.deepEqual(
    snapshot.agents.map((agent) => agent.id),
    ['agent-2', 'agent-1'],
  );
  assert.equal(snapshot.activeAgent, null);
  assert.equal(snapshot.selectedAgentId, null);
  assert.deepEqual(
    snapshot.agents.map((agent) => ({
      title: agent.title,
      parentId: agent.parentId,
      status: agent.status,
      busy: agent.busy,
    })),
    [
      { title: 'Check docs', parentId: 'root', status: 'idle', busy: false },
      { title: 'Inspect tests', parentId: 'root', status: 'idle', busy: false },
    ],
  );

  chat.selectAgent('agent-1');
  snapshot = chat.snapshot();
  assert.equal(snapshot.selectedAgentId, 'agent-1');
  assert.equal(snapshot.activeAgent.id, 'agent-1');
  assert.equal(snapshot.activeAgent.session, 'agent-session-1');
  assert.equal(chat.activeRecord().id, 'agent-1');
  assert.equal(chat.runOf(), undefined);

  chat.selectAgent(null);
  snapshot = chat.snapshot();
  assert.equal(snapshot.activeAgent, null);
  assert.equal(snapshot.selectedAgentId, null);

  chat.selectAgent('agent-2');
  chat.newChat(project.id);
  snapshot = chat.snapshot();
  assert.equal(snapshot.selectedAgentId, null);
  assert.equal(snapshot.activeAgent, null);
  assert.equal(snapshot.agents.length, 0);
  assert.equal(snapshot.current.id, snapshot.drafts[0].id);
  assert.throws(() => chat.selectAgent('missing'), /Agent is unavailable/);
  chat.close();
});

test('root and agent runs run in parallel and route events by session', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', session: 'agent-session-1' }]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();

  await chat.send({ text: 'root work', model });
  assert.equal(harness.calls.prompts.length, 1);
  assert.equal(harness.calls.prompts[0][0], 'root-session');
  assert.equal(chat.snapshot().busy, true);

  chat.selectAgent('agent-1');
  assert.equal(chat.snapshot().busy, false);
  await chat.send({ text: 'agent work', model });
  assert.equal(harness.calls.prompts.length, 2);
  assert.equal(harness.calls.prompts[1][0], 'agent-session-1');
  assert.equal(chat.snapshot().busy, true);
  assert.equal(chat.snapshot().agents.find((agent) => agent.id === 'agent-1').status, 'running');
  assert.equal(chat.snapshot().agents.find((agent) => agent.id === 'agent-1').busy, true);

  harness.emit('session.execution.started', { sessionID: 'root-session' });
  harness.emit('session.text.delta', {
    sessionID: 'root-session',
    assistantMessageID: 'root-a',
    ordinal: 0,
    delta: 'root partial',
  });
  harness.emit('session.text.delta', {
    sessionID: 'agent-session-1',
    assistantMessageID: 'agent-a',
    ordinal: 0,
    delta: 'agent partial',
  });
  harness.emit('session.tool.input.started', {
    sessionID: 'agent-session-1',
    id: 'call_agent',
    name: 'bash',
  });
  harness.emit('session.tool.called', {
    sessionID: 'agent-session-1',
    id: 'call_agent',
    input: { command: 'pwd' },
  });

  const rootTurn = chat.snapshot().current.turns[0];
  assert.deepEqual(
    rootTurn.items.map((item) => [item.kind, item.text ?? item.name]),
    [['text', 'root partial']],
  );
  const agentSnapshot = chat.snapshot();
  const agentTurn = agentSnapshot.activeAgent.turns[0];
  assert.deepEqual(
    agentTurn.items.map((item) => [item.kind, item.text ?? item.name]),
    [
      ['text', 'agent partial'],
      ['tool', 'bash'],
    ],
  );
  assert.equal(agentSnapshot.busy, true);

  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  assert.equal(chat.snapshot().activeAgent.turns[0].status, 'completed');
  assert.equal(chat.snapshot().busy, false);
  assert.equal(chat.snapshot().agents.find((agent) => agent.id === 'agent-1').status, 'idle');

  chat.selectAgent(null);
  assert.equal(chat.snapshot().busy, true);
  assert.equal(chat.snapshot().current.turns[0].status, 'running');
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  assert.equal(chat.snapshot().current.turns[0].status, 'completed');
  assert.equal(chat.snapshot().busy, false);
  chat.close();
});

test('switching chats or creating new chats while a run is active leaves the run alive in background', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  const { project } = seedWorkspace(path, dir, [{ id: 'agent-1', session: 'agent-session-1' }]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'long root work', model });
  const oldId = chat.snapshot().current.id;

  chat.newChat(project.id);
  assert.notEqual(chat.snapshot().current.id, oldId);
  assert.equal(chat.snapshot().busy, false);
  assert.equal(chat.runs.has(oldId), true);
  assert.equal(chat.hasActiveRuns(), true);

  chat.open(oldId);
  assert.equal(chat.snapshot().current.id, oldId);
  assert.equal(chat.snapshot().busy, true);
  assert.equal(chat.snapshot().current.turns[0].status, 'running');
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  assert.equal(chat.snapshot().current.turns[0].status, 'completed');
  assert.equal(chat.snapshot().busy, false);
  chat.close();
});

test('managed agent sessions are never adopted into the parent run', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', session: 'agent-session-1' }]);
  const harness = makeHarness({
    sessionParents: { 'agent-session-1': 'root-session', 'native-task': 'root-session' },
  });
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'root work', model });

  harness.emit('session.created', { sessionID: 'agent-session-1', parentID: 'root-session' });
  harness.emit('session.text.delta', {
    sessionID: 'agent-session-1',
    assistantMessageID: 'agent-a',
    ordinal: 0,
    delta: 'leaked agent text',
  });
  harness.emit('session.tool.input.started', {
    sessionID: 'agent-session-1',
    id: 'call_agent',
    name: 'bash',
  });
  assert.equal(chat.snapshot().current.turns[0].items.length, 0);

  harness.emit('session.created', { sessionID: 'native-task', parentID: 'root-session' });
  harness.emit('session.tool.input.started', {
    sessionID: 'native-task',
    id: 'call_native',
    name: 'read',
  });
  harness.emit('session.tool.called', {
    sessionID: 'native-task',
    id: 'call_native',
    input: { path: 'a.js' },
  });
  harness.emit('session.tool.success', {
    sessionID: 'native-task',
    id: 'call_native',
    content: [{ type: 'text', text: 'native child output' }],
  });
  harness.emit('session.tool.input.started', {
    sessionID: 'agent-session-1',
    id: 'call_agent_2',
    name: 'bash',
  });
  const rootItems = chat.snapshot().current.turns[0].items;
  assert.deepEqual(
    rootItems.map((item) => [item.id, item.output]),
    [['tool:native-task:call_native', 'native child output']],
  );
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  chat.close();
});

test('background agent queue drains after its turn even when another view is selected', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', session: 'agent-session-1' }]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  chat.selectAgent('agent-1');
  await chat.send({ text: 'agent work', model });
  const queued = await chat.send({ text: 'queued follow up', model });
  assert.equal(queued.queued, true);
  assert.equal(chat.snapshot().activeAgent.queue.length, 1);

  chat.selectAgent(null);
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  await settleUntil(() => harness.calls.prompts.length === 2);
  assert.equal(harness.calls.prompts.length, 2);
  assert.equal(harness.calls.prompts[1][0], 'agent-session-1');
  assert.equal(harness.calls.prompts[1][1].text.includes('queued follow up'), true);
  assert.equal(chat.snapshot().selectedAgentId, null);
  assert.equal(chat.snapshot().agents.find((agent) => agent.id === 'agent-1').busy, true);

  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  await settleUntil(() => chat.snapshot().agents.find((agent) => agent.id === 'agent-1').busy === false);
  chat.close();
});

test('stopAgent stops only that agent run and holds its queue', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', session: 'agent-session-1' }]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'root work', model });
  chat.selectAgent('agent-1');
  await chat.send({ text: 'agent work', model });
  await chat.send({ text: 'queued agent', model, mode: 'queue' });

  await chat.stopAgent('agent-1');
  assert.deepEqual(harness.calls.stops, [['agent-session-1']]);
  assert.equal(chat.snapshot().activeAgent.turns[0].status, 'stopped');
  assert.equal(chat.snapshot().activeAgent.queueHeld, true);
  assert.equal(chat.snapshot().busy, false);
  assert.equal(chat.runs.has('root'), true);
  assert.equal(chat.snapshot().agents.find((agent) => agent.id === 'agent-1').status, 'stopped');

  chat.selectAgent(null);
  assert.equal(chat.snapshot().busy, true);
  assert.equal(chat.snapshot().current.turns[0].status, 'running');
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  assert.equal(chat.snapshot().current.turns[0].status, 'completed');
  chat.close();
});

test('interruptForClose interrupts all runs and reopening preserves agents without auto-resuming them', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', session: 'agent-session-1' }]);
  const first = makeHarness();
  const chat = new Chat(first.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'root task', model });
  chat.selectAgent('agent-1');
  await chat.send({ text: 'agent task', model });
  chat.interruptForClose();
  chat.close();

  const stored = new Store(path);
  const loaded = stored.load();
  assert.equal(loaded.records[0].turns[0].status, 'interrupted');
  assert.equal(loaded.records[0].turns[0].error, CLOSE_INTERRUPTION);
  assert.equal(loaded.agents[0].turns[0].status, 'interrupted');
  assert.equal(loaded.agents[0].turns[0].error, CLOSE_INTERRUPTION);
  stored.close();

  const second = makeHarness();
  const reopened = new Chat(second.adapter, path, dir);
  await reopened.init();
  const snapshot = reopened.snapshot();
  assert.equal(snapshot.selectedAgentId, null);
  assert.equal(snapshot.resuming, true);
  assert.equal(snapshot.busy, true);
  assert.equal(snapshot.current.turns[0].status, 'interrupted');
  assert.equal(snapshot.agents[0].status, 'stopped');
  await reopened.refresh();
  await settleUntil(() => second.calls.prompts.length === 1);
  assert.equal(second.calls.prompts.length, 1);
  assert.equal(second.calls.prompts[0][0], 'root-session');
  assert.equal(second.calls.prompts[0][1].text, CONTINUATION_PROMPT);

  reopened.selectAgent('agent-1');
  assert.equal(reopened.snapshot().activeAgent.turns[0].status, 'interrupted');
  assert.equal(reopened.snapshot().busy, false);
  await new Promise((resolveTick) => setTimeout(resolveTick, 5));
  assert.equal(second.calls.prompts.length, 1);
  assert.equal(
    second.calls.prompts.some(([session]) => session === 'agent-session-1'),
    false,
  );
  reopened.close();
});

test('hydrated running agent turns are normalized to interrupted on init', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [
    {
      id: 'agent-1',
      session: 'agent-session-1',
      turns: [
        {
          id: 'agent-turn-1',
          text: 'unfinished',
          attachments: [],
          status: 'running',
          created: 1,
          items: [{ id: 'tool:1', kind: 'tool', name: 'bash', status: 'running' }],
        },
      ],
    },
  ]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  const agent = chat.snapshot().agents[0];
  assert.equal(agent.status, 'stopped');
  chat.selectAgent('agent-1');
  const turn = chat.snapshot().activeAgent.turns[0];
  assert.equal(turn.status, 'interrupted');
  assert.equal(turn.error, CLOSE_INTERRUPTION);
  assert.equal(turn.items[0].status, 'stopped');
  chat.close();
});

test('deleting chats/projects/agents is guarded by active runs and cascades idle agents', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  const { project } = seedWorkspace(path, dir, [
    { id: 'agent-1', session: 'agent-session-1' },
    { id: 'agent-2', session: 'agent-session-2', created: 25, updated: 26 },
  ]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();

  chat.selectAgent('agent-1');
  await chat.send({ text: 'agent work', model });
  assert.throws(() => chat.removeAgent('agent-1'), /Stop the running agent/);
  assert.throws(() => chat.remove('root'), /Stop the running turn/);
  assert.throws(() => chat.deleteProject(project.id, { force: true }), /Stop the running turn/);

  await chat.stopAgent('agent-1');
  chat.removeAgent('agent-1');
  assert.equal(chat.snapshot().selectedAgentId, null);
  assert.equal(chat.snapshot().activeAgent, null);
  assert.deepEqual(
    chat.snapshot().agents.map((agent) => agent.id),
    ['agent-2'],
  );
  const afterAgentRemoval = new Store(path);
  assert.deepEqual(
    afterAgentRemoval.load().agents.map((agent) => agent.id),
    ['agent-2'],
  );
  afterAgentRemoval.close();

  chat.remove('root');
  assert.equal(chat.snapshot().history.length, 0);
  assert.deepEqual(chat.snapshot().agents, []);
  const afterRootRemoval = new Store(path);
  assert.deepEqual(afterRootRemoval.load().records, []);
  assert.deepEqual(afterRootRemoval.load().agents, []);
  afterRootRemoval.close();
  chat.close();
});

test('deleteProject removes idle agents from memory and store', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  const { project } = seedWorkspace(path, dir, [{ id: 'agent-1', session: 'agent-session-1' }]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  chat.deleteProject(project.id, { force: true });
  assert.deepEqual(chat.snapshot().history, []);
  assert.deepEqual(chat.snapshot().agents, []);
  const stored = new Store(path);
  assert.deepEqual(stored.load().agents, []);
  assert.deepEqual(stored.load().records, []);
  stored.close();
  chat.close();
});

test('manual compaction state is tracked per active conversation', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', session: 'agent-session-1' }]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  chat.selectAgent('agent-1');
  const compaction = chat.compact(model);
  await settleUntil(() => harness.calls.compacts.length === 1);
  assert.equal(chat.snapshot().compaction.status, 'running');
  assert.equal(chat.runOf().kind, 'compaction');
  harness.emit('session.compaction.started', {
    sessionID: 'agent-session-1',
    inputID: chat.runOf().inputID,
    reason: 'manual',
  });
  harness.emit('session.compaction.ended', {
    sessionID: 'agent-session-1',
    reason: 'manual',
  });
  await compaction;
  assert.equal(chat.snapshot().compaction.status, 'completed');
  assert.equal(chat.snapshot().activeAgent.turns.length, 0);
  chat.selectAgent(null);
  assert.equal(chat.snapshot().compaction, undefined);
  chat.close();
});
