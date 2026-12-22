import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Chat, CLOSE_INTERRUPTION, CONTINUATION_PROMPT } from '../src/engine/chat/index.mjs';
import { withRuntimeInstructions } from '../src/engine/chat/runtimeInstructions.mjs';
import { providerCapabilities } from '../src/engine/providers/contracts.mjs';
import { ProviderRegistry } from '../src/engine/providers/registry.mjs';
import { Store } from '../src/engine/storage/index.mjs';
import { createProviderHarness } from './helpers/providerHarness.mjs';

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
    forks: [],
    removes: [],
    prompts: [],
    selects: [],
    permissions: [],
    active: 0,
    stops: [],
    steers: [],
    cancels: [],
    compacts: [],
    replies: [],
    generateText: [],
  };
  const modelEntry = {
    ...model,
    instanceId: 'opencode',
    driver: 'opencode',
    name: 'Demo',
    variants: ['high'],
    images: true,
  };
  const threadByNative = new Map();
  let forkCount = 0;
  const capabilities = providerCapabilities(options.capabilities ?? {});
  const provider = {
    instanceId: 'opencode',
    driver: 'opencode',
    displayName: 'Test',
    capabilities,
    async catalog() {
      calls.catalog += 1;
      return {
        instanceId: 'opencode',
        driver: 'opencode',
        displayName: 'Test',
        version: '2.6.4',
        status: 'ready',
        error: null,
        models: [modelEntry],
        capabilities,
      };
    },
    async connectEvents({ onEvent, onLost } = {}) {
      const entry = { onEvent, onLost };
      listeners.add(entry);
      return {
        close() {
          listeners.delete(entry);
        },
      };
    },
    async openThread(input) {
      calls.creates.push([input.directory, input.selection, input.permission]);
      const nativeThreadId =
        options.createResult?.(input.directory, input.selection, input.permission, calls) ??
        `native-${calls.creates.length}`;
      threadByNative.set(nativeThreadId, input.threadId);
      return { nativeThreadId };
    },
    async startTurn(input) {
      const payload = {
        text: input.message.text,
        ...(input.message.files?.length ? { files: input.message.files } : {}),
      };
      calls.prompts.push([input.nativeThreadId, payload]);
      calls.selects.push([input.nativeThreadId, input.selection]);
      calls.permissions.push([input.nativeThreadId, input.permission]);
      threadByNative.set(input.nativeThreadId, input.threadId);
      if (options.promptError) throw options.promptError;
      if (options.promptResult) {
        const admitted = options.promptResult([input.nativeThreadId, payload], calls);
        return { messageId: admitted?.messageId ?? admitted?.data?.id ?? admitted?.id ?? null };
      }
      return { messageId: `msg_${calls.prompts.length}` };
    },
    async forkThread(input) {
      const forkInput = input.before ? { before: input.before } : {};
      calls.forks.push([input.sourceNativeThreadId, forkInput]);
      if (options.forkError) throw options.forkError;
      forkCount += 1;
      const nativeThreadId =
        options.forkResult?.(input.sourceNativeThreadId, forkInput, calls) ?? `forked-${forkCount}`;
      threadByNative.set(nativeThreadId, input.targetThreadId);
      return { nativeThreadId };
    },
    async removeThread(input) {
      calls.removes.push(input.nativeThreadId);
      if (options.removeError) throw options.removeError;
    },
    async steer(input) {
      threadByNative.set(input.nativeThreadId, input.threadId);
      calls.steers.push([
        input.nativeThreadId,
        input.steerId,
        {
          text: input.message.text,
          ...(input.message.files?.length ? { files: input.message.files } : {}),
        },
      ]);
    },
    async cancelSteer(input) {
      threadByNative.set(input.nativeThreadId, input.threadId);
      calls.cancels.push([input.nativeThreadId, input.steerId]);
    },
    async stop(input) {
      threadByNative.set(input.nativeThreadId, input.threadId);
      calls.stops.push([input.nativeThreadId]);
    },
    async compact(input) {
      threadByNative.set(input.nativeThreadId, input.threadId);
      calls.compacts.push([input.nativeThreadId, input.inputId]);
    },
    async respond(input) {
      threadByNative.set(input.nativeThreadId, input.threadId);
      calls.replies.push([input.nativeThreadId, input.requestId, input.decision ?? input.answers]);
    },
    async isThreadActive() {
      calls.active += 1;
      return options.active?.(calls) ?? false;
    },
    async generateText(input) {
      calls.generateText.push(input);
      return options.generatedText ?? '{"summary":"summary","title":"title"}';
    },
    async removeMcpServer() {},
    configureBackgroundCompaction() {},
    close() {},
  };
  const registry = new ProviderRegistry([provider]);
  const translate = (type, data = {}) => {
    const sessionID = data.sessionID;
    const threadId = threadByNative.get(sessionID);
    if (!threadId) return null;
    const toolId = `tool:${sessionID}:${data.id}`;
    const textId = `${data.assistantMessageID}:${data.ordinal ?? 0}`;
    const reasoningId = `reasoning:${data.assistantMessageID}:${data.ordinal ?? 0}`;
    switch (type) {
      case 'session.execution.succeeded':
        return { type: 'turn.completed', threadId, status: 'completed' };
      case 'session.execution.failed':
        return {
          type: 'turn.completed',
          threadId,
          status: 'failed',
          error: data.error ?? { message: 'failed' },
        };
      case 'session.execution.interrupted':
        return { type: 'turn.completed', threadId, status: 'stopped' };
      case 'session.text.delta':
        return { type: 'text.delta', threadId, textId, delta: data.delta };
      case 'session.text.ended':
        return { type: 'text.completed', threadId, textId, text: data.text };
      case 'session.reasoning.delta':
        return { type: 'reasoning.delta', threadId, reasoningId, delta: data.delta };
      case 'session.reasoning.ended':
        return { type: 'reasoning.completed', threadId, reasoningId, text: data.text };
      case 'session.tool.input.started':
        return { type: 'tool.started', threadId, toolId, name: data.name };
      case 'session.tool.called':
        return { type: 'tool.input', threadId, toolId, input: data.input };
      case 'session.tool.input.ended':
        return { type: 'tool.input', threadId, toolId, input: data.text };
      case 'session.tool.success':
        return { type: 'tool.completed', threadId, toolId, content: data.content, metadata: data.metadata };
      case 'session.tool.failed':
        return {
          type: 'tool.failed',
          threadId,
          toolId,
          error: data.error ?? { message: 'Tool failed' },
          content: data.content,
          metadata: data.metadata,
        };
      case 'session.compaction.started':
        return {
          type: 'compaction.started',
          threadId,
          reason: data.reason,
          ...(data.inputID ? { inputId: data.inputID } : {}),
        };
      case 'session.compaction.ended':
        return {
          type: 'compaction.completed',
          threadId,
          reason: data.reason,
          ...(data.inputID ? { inputId: data.inputID } : {}),
        };
      case 'session.compaction.failed':
        return {
          type: 'compaction.failed',
          threadId,
          reason: data.reason,
          ...(data.inputID ? { inputId: data.inputID } : {}),
          ...(data.error ? { error: data.error } : {}),
        };
      case 'session.inbox.delivered':
        return { type: 'steer.delivered', threadId, steerId: data.inboxID };
      case 'session.inbox.cancelled':
        return { type: 'steer.cancelled', threadId, steerId: data.inboxID };
      case 'permission.asked':
        return {
          type: 'permission.requested',
          threadId,
          request: {
            id: data.id,
            name: data.action,
            resources: data.resources ?? [],
            save: data.save ?? [],
          },
        };
      case 'permission.replied':
        return {
          type: 'permission.resolved',
          threadId,
          requestId: data.requestID ?? data.id,
          ...(data.reply ? { decision: data.reply } : {}),
        };
      case 'form.created':
        return {
          type: 'question.requested',
          threadId,
          request: {
            id: data.form.id,
            title: data.form.title,
            questions: [],
            error: 'Unsupported form in test harness.',
          },
        };
      case 'form.replied':
        return { type: 'question.resolved', threadId, requestId: data.requestID ?? data.id };
      case 'form.cancelled':
        return { type: 'question.resolved', threadId, requestId: data.requestID ?? data.id, declined: true };
      default:
        return null;
    }
  };
  return {
    adapter: registry,
    registry,
    provider,
    calls,
    emit(type, data = {}, id = crypto.randomUUID()) {
      const neutral = translate(type, data);
      if (!neutral) return;
      const { type: eventType, ...fields } = neutral;
      for (const listener of [...listeners]) listener.onEvent({ id, ...fields, type: eventType });
    },
    listeners,
  };
}

function seedWorkspace(path, dir, agents = [], options = {}) {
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
    ...(options.root ?? {}),
  });
  for (const [index, turn] of (options.rootTurns ?? []).entries()) store.saveTurn('root', turn, index);
  for (const extra of options.extraRoots ?? []) {
    store.saveChat({
      id: extra.id,
      projectId: extra.projectId ?? project.id,
      directory: root,
      title: extra.title ?? extra.id,
      updated: extra.updated ?? 30,
      created: extra.created ?? 30,
      session: extra.session,
      selection: extra.selection ?? model,
      permission: extra.permission,
    });
    for (const [index, turn] of (extra.turns ?? []).entries()) store.saveTurn(extra.id, turn, index);
  }
  for (const agent of agents) {
    store.saveChat({
      id: agent.id,
      parentId: agent.parentId ?? 'root',
      projectId: agent.projectId ?? project.id,
      directory: root,
      title: agent.title ?? 'Agent task',
      updated: agent.updated ?? 20,
      created: agent.created ?? 20,
      session: agent.session,
      selection: agent.selection ?? model,
      permission: agent.permission,
      ...(agent.origin ? { origin: agent.origin } : {}),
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
      selection: { instanceId: 'opencode', providerID: 'test', id: 'demo', variant: 'high' },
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
  chat.setAgentPoke({ enabled: false });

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
  assert.deepEqual(rootItems, []);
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

test('reopening auto-resumes interrupted root and current-thread agents in parallel', async (t) => {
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
  await chat.send({ text: 'queued follow up', model, mode: 'queue' });
  chat.interruptForClose();
  chat.close();

  const stored = new Store(path);
  const loaded = stored.load();
  assert.equal(loaded.records[0].turns[0].status, 'interrupted');
  assert.equal(loaded.records[0].turns[0].error, CLOSE_INTERRUPTION);
  assert.equal(loaded.agents[0].turns[0].status, 'interrupted');
  assert.equal(loaded.agents[0].turns[0].error, CLOSE_INTERRUPTION);
  assert.equal(loaded.agents[0].queueHeld, true);
  stored.close();

  const second = makeHarness();
  const reopened = new Chat(second.adapter, path, dir);
  await reopened.init();
  let snapshot = reopened.snapshot();
  assert.equal(snapshot.selectedAgentId, null);
  assert.equal(snapshot.resuming, true);
  assert.equal(snapshot.busy, true);
  assert.equal(snapshot.current.turns[0].status, 'interrupted');
  assert.equal(snapshot.agents[0].status, 'running');
  assert.equal(snapshot.agents[0].busy, true);
  reopened.selectAgent('agent-1');
  snapshot = reopened.snapshot();
  assert.equal(snapshot.activeAgent.turns[0].status, 'interrupted');
  assert.equal(snapshot.resuming, true);
  assert.equal(snapshot.busy, true);
  assert.equal(snapshot.activeAgent.queueHeld, true);
  assert.equal(snapshot.activeAgent.queue.length, 1);

  await Promise.all([reopened.refresh(), reopened.refresh()]);
  await settleUntil(() => second.calls.prompts.length === 2);
  assert.equal(second.calls.prompts.length, 2);
  assert.equal(second.calls.creates.length, 0);
  assert.deepEqual(
    second.calls.prompts.map(([session, payload]) => [session, payload.text]),
    [
      ['root-session', withRuntimeInstructions(CONTINUATION_PROMPT)],
      ['agent-session-1', withRuntimeInstructions(CONTINUATION_PROMPT)],
    ].sort(([left], [right]) => (left === 'root-session' ? -1 : right === 'root-session' ? 1 : 0)),
  );
  assert.equal(
    second.calls.selects.some(([session]) => session === 'agent-session-1'),
    true,
  );
  assert.equal(
    second.calls.permissions.some(([session]) => session === 'agent-session-1'),
    true,
  );
  snapshot = reopened.snapshot();
  assert.equal(snapshot.activeAgent.turns[0].status, 'running');
  assert.equal(snapshot.activeAgent.turns[0].resumeAttempts, 1);
  assert.equal(
    snapshot.activeAgent.turns[0].items.some(
      (item) => item.kind === 'notice' && item.text === 'Resumed after GolemCode closed',
    ),
    true,
  );

  second.emit('session.text.delta', {
    sessionID: 'agent-session-1',
    assistantMessageID: 'resumed-a',
    ordinal: 0,
    delta: 'agent resumed reply',
  });
  second.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  snapshot = reopened.snapshot();
  assert.equal(snapshot.activeAgent.turns.length, 1);
  assert.equal(snapshot.activeAgent.turns[0].status, 'completed');
  assert.equal(snapshot.activeAgent.turns[0].resumeAttempts, 1);
  assert.equal(
    snapshot.activeAgent.turns[0].items.some((item) => item.kind === 'text' && item.text === 'agent resumed reply'),
    true,
  );
  assert.equal(snapshot.agents[0].status, 'idle');
  assert.equal(snapshot.agents[0].busy, false);

  reopened.selectAgent(null);
  assert.equal(reopened.snapshot().current.turns[0].status, 'running');
  assert.equal(reopened.snapshot().busy, true);
  second.emit('session.execution.succeeded', { sessionID: 'root-session' });
  assert.equal(reopened.snapshot().current.turns[0].status, 'completed');

  reopened.selectAgent('agent-1');
  assert.equal(reopened.snapshot().activeAgent.queueHeld, true);
  assert.equal(reopened.snapshot().activeAgent.queue.length, 1);
  assert.equal(second.calls.prompts.length, 2);
  reopened.close();

  const third = makeHarness();
  const again = new Chat(third.adapter, path, dir);
  await again.init();
  assert.equal(again.snapshot().agents[0].status, 'idle');
  assert.equal(again.snapshot().current.turns[0].status, 'completed');
  await again.refresh();
  await new Promise((resolveTick) => setTimeout(resolveTick, 10));
  assert.equal(third.calls.prompts.length, 0);
  again.close();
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
  assert.equal(agent.status, 'running');
  assert.equal(agent.busy, true);
  chat.selectAgent('agent-1');
  const turn = chat.snapshot().activeAgent.turns[0];
  assert.equal(turn.status, 'interrupted');
  assert.equal(turn.error, CLOSE_INTERRUPTION);
  assert.equal(turn.items[0].status, 'stopped');
  assert.equal(chat.snapshot().resuming, true);
  chat.close();
});

test('startup auto-resume covers every interrupted thread and agent with isolated failures and caps', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  const interruptedTurn = (id, resumeAttempts = 0) => ({
    id,
    text: 'interrupted task',
    attachments: [],
    status: 'interrupted',
    created: 1,
    finished: 2,
    error: CLOSE_INTERRUPTION,
    resumeAttempts,
    items: [],
  });
  seedWorkspace(
    path,
    dir,
    [
      {
        id: 'agent-missing',
        session: null,
        turns: [interruptedTurn('missing-turn')],
      },
      {
        id: 'agent-capped',
        session: 'agent-capped-session',
        turns: [interruptedTurn('capped-turn', 3)],
      },
      {
        id: 'agent-ok',
        session: 'agent-ok-session',
        turns: [interruptedTurn('ok-turn', 2)],
      },
      {
        id: 'agent-other',
        parentId: 'other-root',
        session: 'agent-other-session',
        turns: [interruptedTurn('other-turn')],
      },
    ],
    {
      root: { selection: model },
      rootTurns: [interruptedTurn('root-turn')],
      extraRoots: [
        {
          id: 'other-root',
          title: 'Other thread',
          session: 'other-root-session',
          turns: [interruptedTurn('other-root-turn')],
        },
      ],
    },
  );
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  assert.equal(chat.resumePendingFor(chat.agentById('agent-ok')), true);
  assert.equal(chat.resumePendingFor(chat.agentById('agent-missing')), true);
  assert.equal(chat.resumePendingFor(chat.agentById('agent-capped')), false);
  assert.equal(chat.resumePendingFor(chat.agents.find((entry) => entry.id === 'agent-other')), true);
  assert.equal(chat.resumePendingFor(chat.records.find((entry) => entry.id === 'other-root')), true);
  let snapshot = chat.snapshot();
  const capped = snapshot.agents.find((entry) => entry.id === 'agent-capped');
  assert.equal(capped.status, 'failed');
  assert.equal(capped.busy, false);
  assert.equal(
    chat.agentById('agent-capped').turns[0].error,
    'GolemCode closed while resuming this turn too many times.',
  );
  assert.equal(chat.agentById('agent-capped').turns[0].resumeAttempts, 3);
  const otherHistory = snapshot.history.find((entry) => entry.id === 'other-root');
  assert.equal(otherHistory.busy, true);
  const otherThread = snapshot.workspace.threads.find((entry) => entry.id === 'other-root');
  assert.equal(otherThread.status, 'resuming');

  await chat.refresh();
  await settleUntil(() => harness.calls.prompts.length === 4);
  assert.equal(harness.calls.prompts.length, 4);
  assert.deepEqual(
    harness.calls.prompts
      .map(([session, payload]) => [session, payload.text])
      .sort(([left], [right]) => left.localeCompare(right)),
    [
      ['root-session', withRuntimeInstructions(CONTINUATION_PROMPT)],
      ['agent-ok-session', withRuntimeInstructions(CONTINUATION_PROMPT)],
      ['other-root-session', withRuntimeInstructions(CONTINUATION_PROMPT)],
      ['agent-other-session', withRuntimeInstructions(CONTINUATION_PROMPT)],
    ].sort(([left], [right]) => left.localeCompare(right)),
  );
  assert.equal(harness.calls.creates.length, 0);
  assert.equal(harness.calls.stops.length, 0);
  const missing = chat.agentById('agent-missing');
  assert.equal(missing.turns[0].status, 'failed');
  assert.equal(missing.turns[0].error, 'The provider could not find this session to continue.');
  assert.equal(missing.turns[0].resumeAttempts, 0);
  assert.equal(chat.agentById('agent-ok').turns[0].status, 'running');
  assert.equal(chat.agentById('agent-ok').turns[0].resumeAttempts, 3);
  assert.equal(chat.agents.find((entry) => entry.id === 'agent-other').turns[0].status, 'running');
  assert.equal(chat.records.find((entry) => entry.id === 'other-root').turns[0].status, 'running');

  harness.emit('session.execution.succeeded', { sessionID: 'agent-ok-session' });
  assert.equal(chat.agentById('agent-ok').turns[0].status, 'completed');
  assert.equal(chat.agentById('agent-ok').turns[0].resumeAttempts, 3);
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  assert.equal(chat.current.turns[0].status, 'completed');
  harness.emit('session.execution.succeeded', { sessionID: 'other-root-session' });
  harness.emit('session.execution.succeeded', { sessionID: 'agent-other-session' });

  chat.open('other-root');
  snapshot = chat.snapshot();
  assert.equal(snapshot.current.id, 'other-root');
  assert.equal(snapshot.current.turns[0].status, 'completed');
  const other = snapshot.agents.find((entry) => entry.id === 'agent-other');
  assert.equal(other.status, 'idle');
  assert.equal(other.busy, false);
  assert.equal(chat.agents.find((entry) => entry.id === 'agent-other').turns[0].status, 'completed');
  const stored = new Store(path);
  assert.equal(stored.load().agents.find((entry) => entry.id === 'agent-other').turns[0].status, 'completed');
  assert.equal(stored.load().records.find((entry) => entry.id === 'other-root').turns[0].status, 'completed');
  stored.close();
  chat.close();
});

test('stopAgent cancels pending agent auto-resume and guards reject deletion while pending', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  const { project } = seedWorkspace(path, dir, [{ id: 'agent-1', session: 'agent-session-1' }]);
  const first = makeHarness();
  const chat = new Chat(first.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  chat.selectAgent('agent-1');
  await chat.send({ text: 'agent task', model });
  await chat.send({ text: 'queued follow up', model, mode: 'queue' });
  chat.interruptForClose();
  chat.close();

  const second = makeHarness();
  const reopened = new Chat(second.adapter, path, dir);
  await reopened.init();
  assert.equal(reopened.snapshot().resuming, false);
  assert.equal(reopened.snapshot().agents[0].status, 'running');
  assert.throws(() => reopened.removeAgent('agent-1'), /Stop the running agent/);
  assert.throws(() => reopened.remove('root'), /Stop the running turn/);
  assert.throws(() => reopened.deleteProject(project.id, { force: true }), /Stop the running turn/);
  reopened.selectAgent('agent-1');
  assert.equal(reopened.snapshot().busy, true);
  assert.equal(reopened.snapshot().resuming, true);
  await reopened.stopAgent('agent-1');
  assert.equal(second.calls.stops.length, 0);
  const snapshot = reopened.snapshot();
  assert.equal(snapshot.activeAgent.turns[0].status, 'stopped');
  assert.equal(snapshot.activeAgent.turns[0].error, undefined);
  assert.equal(snapshot.activeAgent.queueHeld, true);
  assert.equal(snapshot.activeAgent.queue.length, 1);
  assert.equal(snapshot.agents[0].status, 'stopped');
  assert.equal(snapshot.agents[0].busy, false);
  assert.equal(snapshot.busy, false);
  assert.equal(snapshot.resuming, false);
  await reopened.refresh();
  await new Promise((resolveTick) => setTimeout(resolveTick, 10));
  assert.equal(second.calls.prompts.length, 0);
  reopened.close();

  const third = makeHarness();
  const again = new Chat(third.adapter, path, dir);
  await again.init();
  assert.equal(again.snapshot().agents[0].status, 'stopped');
  await again.refresh();
  await new Promise((resolveTick) => setTimeout(resolveTick, 10));
  assert.equal(third.calls.prompts.length, 0);
  again.close();
});

test('pending agent auto-resume does not block navigation and resumes in background', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  const { project } = seedWorkspace(path, dir, [
    {
      id: 'agent-1',
      session: 'agent-session-1',
      turns: [
        {
          id: 'agent-turn-1',
          text: 'unfinished',
          attachments: [],
          status: 'interrupted',
          created: 1,
          finished: 2,
          error: CLOSE_INTERRUPTION,
          items: [],
        },
      ],
    },
  ]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  assert.equal(chat.snapshot().resuming, false);
  assert.equal(chat.snapshot().agents[0].status, 'running');
  chat.newChat(project.id);
  assert.equal(chat.snapshot().busy, false);
  assert.equal(chat.snapshot().current.id !== 'root', true);
  await chat.refresh();
  await settleUntil(() => harness.calls.prompts.length === 1);
  assert.equal(harness.calls.prompts.length, 1);
  assert.equal(harness.calls.prompts[0][0], 'agent-session-1');
  assert.equal(harness.calls.prompts[0][1].text, withRuntimeInstructions(CONTINUATION_PROMPT));
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  assert.equal(chat.snapshot().current.turns.length, 0);
  const stored = new Store(path);
  assert.equal(stored.load().agents[0].turns[0].status, 'completed');
  stored.close();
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

function liveHandoffRun() {
  return {
    kind: 'prompt',
    chat: { session: 'parent-session' },
    promptMessageId: 'msg_parent_2',
    turn: {
      id: 'turn_parent',
      text: 'second task request',
      attachments: ['notes.txt'],
      status: 'running',
      items: [
        { id: 'text:1', kind: 'text', text: 'partial visible answer' },
        { id: 'reasoning:1', kind: 'reasoning', text: 'private-thought-secret', status: 'running' },
        {
          id: 'tool:1',
          kind: 'tool',
          name: 'bash',
          status: 'running',
          input: { command: 'echo ok' },
        },
        {
          id: 'tool:2',
          kind: 'tool',
          name: 'read',
          status: 'completed',
          input: { path: 'a.js' },
          output: 'x'.repeat(2500),
        },
        { id: 'permission:1', kind: 'permission', name: 'shell', resources: ['rm'] },
      ],
    },
  };
}

test('buildLiveHandoff captures request, visible partial text and tool status, excludes reasoning and clips tools', async () => {
  const { buildLiveHandoff } = await import('../src/engine/chat/agents.mjs');
  const text = buildLiveHandoff(liveHandoffRun());
  assert.match(text, /Context snapshot from the parent thread/);
  assert.match(text, /Parent request:\nsecond task request/);
  assert.match(text, /partial visible answer/);
  assert.match(text, /Attachments: notes\.txt/);
  assert.match(text, /- bash \[running\]/);
  assert.match(text, /echo ok/);
  assert.match(text, /- read \[completed\]/);
  assert.match(text, /…/);
  assert.equal(text.includes('private-thought-secret'), false);
  assert.equal(text.includes('permission'), false);
  assert.match(text, /Your task:\s*$/);
  assert.equal(text.length < 6000, true);
});

test('spawnAgent idle forks full parent session and inherits selection and permission', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'first turn', model });
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await chat.pick({ ...model, variant: 'high' });
  await chat.setPermission('supervised');
  harness.calls.permissions.length = 0;
  harness.calls.selects.length = 0;

  const result = await chat.spawnAgent({ query: '  inspect   tests ', model: { ...model, variant: 'high' } });
  assert.equal(result.title, 'inspect tests');
  assert.deepEqual(harness.calls.forks, [['root-session', {}]]);
  assert.equal(harness.calls.creates.length, 0);
  assert.equal(harness.calls.prompts.length, 2);
  assert.equal(harness.calls.prompts[1][0], 'forked-1');
  assert.deepEqual(harness.calls.prompts[1][1], { text: withRuntimeInstructions('inspect   tests') });
  assert.deepEqual(harness.calls.selects, [
    ['forked-1', { instanceId: 'opencode', providerID: 'test', id: 'demo', variant: 'high' }],
  ]);
  assert.deepEqual(harness.calls.permissions, [['forked-1', 'supervised']]);

  let snapshot = chat.snapshot();
  assert.equal(snapshot.selectedAgentId, null);
  assert.equal(snapshot.activeAgent, null);
  assert.equal(snapshot.agents.length, 1);
  const summary = snapshot.agents[0];
  assert.equal(summary.id, result.id);
  assert.equal(summary.title, 'inspect tests');
  assert.equal(summary.parentId, 'root');
  assert.equal(summary.busy, true);
  assert.equal(summary.status, 'running');
  assert.deepEqual(summary.selection, { instanceId: 'opencode', providerID: 'test', id: 'demo', variant: 'high' });

  const stored = new Store(path);
  const saved = stored.load().agents[0];
  assert.equal(saved.parentId, 'root');
  assert.equal(saved.permission, 'supervised');
  assert.deepEqual(saved.selection, { instanceId: 'opencode', providerID: 'test', id: 'demo', variant: 'high' });
  assert.equal(saved.turns[0].text, 'inspect   tests');
  assert.equal(saved.session, 'forked-1');
  assert.equal(saved.providerThreads.length, 1);
  assert.equal(saved.activeProviderThreadId, saved.providerThreads[0].id);
  assert.equal(saved.providerThreads[0].instanceId, 'opencode');
  assert.equal(saved.providerThreads[0].nativeThreadId, 'forked-1');
  assert.deepEqual(saved.providerThreads[0].selection, {
    instanceId: 'opencode',
    providerID: 'test',
    id: 'demo',
    variant: 'high',
  });
  stored.close();

  chat.selectAgent(result.id);
  snapshot = chat.snapshot();
  assert.equal(snapshot.activeAgent.id, result.id);
  assert.equal(snapshot.activeAgent.turns[0].text, 'inspect   tests');
  assert.equal(snapshot.busy, true);
  harness.emit('session.execution.succeeded', { sessionID: 'forked-1' });
  assert.equal(chat.snapshot().activeAgent.turns[0].status, 'completed');
  assert.equal(chat.snapshot().busy, false);
  chat.close();
});

test('spawnAgent falls back to handoff when provider cannot fork or parent and child instances differ', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir);
  const noFork = makeHarness({ capabilities: { fork: false } });
  const chat = new Chat(noFork.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'first turn', model });
  noFork.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await chat.spawnAgent({ query: 'child task', model });
  assert.equal(noFork.calls.forks.length, 0);
  assert.equal(noFork.calls.creates.length, 1);
  assert.equal(noFork.calls.prompts.length, 2);
  assert.match(noFork.calls.prompts[1][1].text, /first turn/);
  assert.match(noFork.calls.prompts[1][1].text, /child task/);
  chat.close();

  const otherDir = await tempDir(t);
  const otherPath = join(otherDir, 'chats.db');
  const rootHarness = createProviderHarness({
    instanceId: 'opencode',
    models: [{ ...model, name: 'Demo', variants: [], images: false }],
  });
  const childHarness = createProviderHarness({
    instanceId: 'codex',
    models: [{ providerID: 'codex', id: 'gpt-x', name: 'Codex', variants: [], images: false }],
  });
  const registry = new ProviderRegistry([rootHarness.provider, childHarness.provider]);
  const cross = new Chat(registry, otherPath, otherDir);
  await cross.init();
  await cross.refresh();
  await cross.send({ text: 'first request', model });
  const rootId = cross.snapshot().current.id;
  rootHarness.emit('text.completed', { textId: 'a:0', text: 'first answer' }, { threadId: rootId });
  rootHarness.emit('turn.completed', { status: 'completed' }, { threadId: rootId });
  await cross.spawnAgent({
    query: 'child task',
    model: { instanceId: 'codex', providerID: 'codex', id: 'gpt-x' },
  });
  assert.equal(rootHarness.calls.forkThread.length, 0);
  assert.equal(childHarness.calls.openThread.length, 1);
  assert.equal(childHarness.calls.startTurn.length, 1);
  const childText = childHarness.calls.startTurn[0].message.text;
  assert.match(childText, /first request/);
  assert.match(childText, /first answer/);
  assert.match(childText, /child task/);
  cross.close();
});

test('spawnAgent while busy snapshots live turn and forks completed history before active prompt', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'first task', model });
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await chat.send({ text: 'second task request', model });
  const parentRun = chat.runs.get('root');
  assert.equal(parentRun.promptMessageId, 'msg_2');
  harness.emit('session.text.delta', {
    sessionID: 'root-session',
    assistantMessageID: 'p',
    ordinal: 0,
    delta: 'partial visible answer',
  });
  harness.emit('session.reasoning.delta', {
    sessionID: 'root-session',
    assistantMessageID: 'r',
    ordinal: 0,
    delta: 'secret chain of thought',
  });
  harness.emit('session.tool.input.started', {
    sessionID: 'root-session',
    id: 'call_live',
    name: 'bash',
  });
  harness.emit('session.tool.called', {
    sessionID: 'root-session',
    id: 'call_live',
    input: { command: 'ls -la' },
  });

  const result = await chat.spawnAgent({ query: 'summarize plan', model });
  assert.deepEqual(harness.calls.forks, [['root-session', { before: 'msg_2' }]]);
  assert.equal(harness.calls.prompts.length, 3);
  assert.equal(harness.calls.prompts[2][0], 'forked-1');
  const childText = harness.calls.prompts[2][1].text;
  assert.match(childText, /Parent request:\nsecond task request/);
  assert.match(childText, /partial visible answer/);
  assert.match(childText, /- bash \[running\]/);
  assert.match(childText, /ls -la/);
  assert.match(childText, /Your task:\n\nsummarize plan$/);
  assert.equal(childText.includes('secret chain of thought'), false);
  assert.equal(chat.runs.get('root'), parentRun);
  assert.equal(chat.snapshot().selectedAgentId, null);
  assert.equal(chat.snapshot().agents[0].id, result.id);
  assert.equal(chat.snapshot().agents[0].busy, true);

  chat.selectAgent(result.id);
  assert.equal(chat.snapshot().activeAgent.id, result.id);
  harness.emit('session.text.delta', {
    sessionID: 'forked-1',
    assistantMessageID: 'child-a',
    ordinal: 0,
    delta: 'child reply',
  });
  harness.emit('session.execution.succeeded', { sessionID: 'forked-1' });
  assert.equal(chat.snapshot().activeAgent.turns[0].status, 'completed');
  chat.selectAgent(null);
  assert.equal(chat.snapshot().busy, true);
  assert.equal(chat.snapshot().current.turns.at(-1).status, 'running');
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  assert.equal(chat.snapshot().current.turns.at(-1).status, 'completed');
  chat.close();
});

test('spawnAgent during first active turn uses fresh session with live handoff', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'first request', model });
  harness.emit('session.text.delta', {
    sessionID: 'root-session',
    assistantMessageID: 'p',
    ordinal: 0,
    delta: 'half done',
  });

  const result = await chat.spawnAgent({ query: 'do side work', model });
  assert.equal(harness.calls.forks.length, 0);
  assert.equal(harness.calls.creates.length, 1);
  assert.equal(harness.calls.creates[0][0], resolve(dir));
  assert.equal(harness.calls.creates[0][1].providerID, 'test');
  assert.equal(harness.calls.prompts.at(-1)[0], 'native-1');
  const text = harness.calls.prompts.at(-1)[1].text;
  assert.match(text, /Parent request:\nfirst request/);
  assert.match(text, /half done/);
  assert.match(text, /Your task:\n\ndo side work$/);
  assert.equal(chat.runs.has('root'), true);
  assert.equal(chat.snapshot().agents[0].id, result.id);
  assert.equal(chat.snapshot().agents[0].busy, true);
  chat.close();
});

test('spawnAgent from blank draft promotes thread and creates fresh agent, surviving restart', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  const parentId = chat.snapshot().current.id;
  assert.equal(
    chat.snapshot().drafts.some((draft) => draft.id === parentId),
    true,
  );

  const result = await chat.spawnAgent({ query: 'inspect tests', model });
  assert.equal(harness.calls.forks.length, 0);
  assert.equal(harness.calls.creates.length, 1);
  assert.equal(harness.calls.creates[0][0], resolve(dir));
  assert.equal(harness.calls.prompts.at(-1)[0], 'native-1');
  assert.equal(harness.calls.prompts.at(-1)[1].text, withRuntimeInstructions('inspect tests'));
  let snapshot = chat.snapshot();
  assert.equal(snapshot.current.id, parentId);
  assert.equal(snapshot.selectedAgentId, null);
  assert.equal(snapshot.drafts.length, 0);
  assert.deepEqual(
    snapshot.history.map((entry) => entry.id),
    [parentId],
  );
  assert.equal(snapshot.agents[0].id, result.id);
  chat.selectAgent(result.id);
  assert.equal(chat.snapshot().activeAgent.permission, 'full-access');
  chat.close();

  const reopenedHarness = makeHarness();
  const reopened = new Chat(reopenedHarness.adapter, path, dir);
  await reopened.init();
  snapshot = reopened.snapshot();
  assert.equal(snapshot.current.id, parentId);
  assert.equal(snapshot.current.turns.length, 0);
  assert.equal(snapshot.drafts.length, 0);
  assert.deepEqual(
    snapshot.history.map((entry) => entry.id),
    [parentId],
  );
  assert.equal(snapshot.agents.length, 1);
  assert.equal(snapshot.agents[0].title, 'inspect tests');
  reopened.close();
});

test('spawnAgent rejects invalid state and input without creating records', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', session: 'agent-session-1' }]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();

  await assert.rejects(chat.spawnAgent({ query: '   ', model }), /Write what the agent should do/);
  await assert.rejects(
    chat.spawnAgent({ query: 'x', model: { providerID: 'missing', id: 'none' } }),
    /Choose an available model/,
  );
  chat.selectAgent('agent-1');
  await assert.rejects(chat.spawnAgent({ query: 'nested', model }), /Spawn agents from the main thread/);
  chat.selectAgent(null);

  chat.runs.set('root', { kind: 'compaction', chat: chat.current });
  await assert.rejects(chat.spawnAgent({ query: 'blocked', model }), /Wait for the current operation/);
  chat.runs.delete('root');

  await chat.send({ text: 'first turn', model });
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await chat.send({ text: 'second turn', model });
  chat.runs.get('root').promptMessageId = null;
  await assert.rejects(chat.spawnAgent({ query: 'no boundary', model }), /Could not snapshot the running thread/);
  assert.equal(chat.snapshot().agents.length, 1);
  assert.equal(chat.snapshot().agents[0].id, 'agent-1');
  assert.equal(harness.calls.forks.length, 0);
  chat.close();
});

test('spawnAgent rolls back child session/agent and promoted draft when fork or prompt fails', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir);
  const options = {};
  const harness = makeHarness(options);
  let chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'first turn', model });
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  options.forkError = new Error('fork failed');
  await assert.rejects(chat.spawnAgent({ query: 'cannot fork', model }), /fork failed/);
  assert.equal(chat.snapshot().agents.length, 0);
  let stored = new Store(path);
  assert.equal(stored.load().agents.length, 0);
  stored.close();
  chat.close();

  const draftHarness = makeHarness(options);
  options.forkError = null;
  options.promptError = new Error('prompt rejected');
  chat = new Chat(draftHarness.adapter, join(dir, 'draft.db'), dir);
  await chat.init();
  await chat.refresh();
  const draftId = chat.snapshot().current.id;
  await assert.rejects(chat.spawnAgent({ query: 'will fail', model }), /prompt rejected/);
  const snapshot = chat.snapshot();
  assert.equal(snapshot.current.id, draftId);
  assert.equal(snapshot.history.length, 0);
  assert.deepEqual(
    snapshot.drafts.map((draft) => draft.id),
    [draftId],
  );
  assert.deepEqual(snapshot.agents, []);
  assert.deepEqual(draftHarness.calls.removes, ['native-1']);
  stored = new Store(join(dir, 'draft.db'));
  assert.deepEqual(stored.load().records, []);
  assert.deepEqual(stored.load().agents, []);
  stored.close();
  chat.close();
});

test('spawnAgent forwards text and image attachments to the child turn and model payload', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'first turn', model });
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });

  const result = await chat.spawnAgent({
    query: 'inspect notes',
    model,
    attachments: [
      { name: 'notes.txt', bytes: new TextEncoder().encode('secret context') },
      { name: 'pic.png', bytes: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]) },
    ],
  });
  assert.equal(result.title, 'inspect notes');
  assert.deepEqual(harness.calls.forks, [['root-session', {}]]);
  assert.equal(harness.calls.prompts.length, 2);
  const payload = harness.calls.prompts[1][1];
  assert.match(payload.text, /inspect notes/);
  assert.match(payload.text, /Attached text files \(JSON\):/);
  assert.match(payload.text, /secret context/);
  assert.equal(payload.files.length, 1);
  assert.equal(payload.files[0].name, 'pic.png');
  assert.match(payload.files[0].uri, /^data:image\/png;base64,/);

  const stored = new Store(path);
  const saved = stored.load().agents[0];
  assert.equal(saved.turns[0].text, 'inspect notes');
  assert.deepEqual(saved.turns[0].attachments, ['notes.txt', 'pic.png']);
  stored.close();
  chat.close();
});

test('spawnAgent allows attachment-only input and titles from the first attachment name', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'first turn', model });
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });

  const result = await chat.spawnAgent({
    query: '   ',
    model,
    attachments: [{ name: 'notes.txt', bytes: new TextEncoder().encode('only attachment') }],
  });
  assert.equal(result.title, 'notes.txt');
  const payload = harness.calls.prompts[1][1];
  assert.match(payload.text, /Attached text files \(JSON\):/);
  assert.match(payload.text, /only attachment/);
  const stored = new Store(path);
  const saved = stored.load().agents[0];
  assert.equal(saved.turns[0].text, '');
  assert.deepEqual(saved.turns[0].attachments, ['notes.txt']);
  stored.close();
  chat.close();
});

test('spawnAgent validates attachments before creating a session or promoting a draft', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  const { project } = seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  chat.newChat(project.id);
  const draftId = chat.snapshot().current.id;

  await assert.rejects(
    chat.spawnAgent({
      query: 'bad',
      model,
      attachments: [{ name: 'bad.bin', bytes: Uint8Array.of(255) }],
    }),
    /UTF-8/,
  );
  await assert.rejects(
    chat.spawnAgent({
      query: 'too many',
      model,
      attachments: Array.from({ length: 7 }, (_, index) => ({
        name: `note-${index}.txt`,
        bytes: new TextEncoder().encode('x'),
      })),
    }),
    /Attach up to six files/,
  );

  assert.deepEqual(harness.calls.creates, []);
  assert.deepEqual(harness.calls.forks, []);
  assert.deepEqual(harness.calls.prompts, []);
  const snapshot = chat.snapshot();
  assert.deepEqual(snapshot.agents, []);
  assert.equal(snapshot.history.length, 1);
  assert.equal(snapshot.current.id, draftId);
  assert.equal(
    snapshot.drafts.some((draft) => draft.id === draftId),
    true,
  );
  chat.close();
});

test('spawnAgent while busy keeps live handoff and adds the child attachments', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'first task', model });
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await chat.send({ text: 'second task request', model });
  harness.emit('session.text.delta', {
    sessionID: 'root-session',
    assistantMessageID: 'p',
    ordinal: 0,
    delta: 'partial visible answer',
  });

  await chat.spawnAgent({
    query: 'child task',
    model,
    attachments: [{ name: 'notes.txt', bytes: new TextEncoder().encode('child context') }],
  });
  assert.equal(harness.calls.prompts.length, 3);
  const payload = harness.calls.prompts[2][1];
  assert.match(payload.text, /Context snapshot from the parent thread/);
  assert.match(payload.text, /second task request/);
  assert.match(payload.text, /partial visible answer/);
  assert.match(payload.text, /child task/);
  assert.match(payload.text, /child context/);

  const stored = new Store(path);
  const saved = stored.load().agents[0];
  assert.deepEqual(saved.turns[0].attachments, ['notes.txt']);
  stored.close();
  assert.deepEqual(chat.current.turns[1].attachments, []);
  chat.close();
});

test('spawnAgentForRoot spawns under explicit root while another chat and agent are selected', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', parentId: 'other-root', session: 'agent-session-1' }], {
    root: { selection: model },
    rootTurns: [
      {
        id: 'root-turn',
        text: 'completed root work',
        attachments: [],
        status: 'completed',
        created: 1,
        finished: 2,
        items: [{ id: 'x', kind: 'text', text: 'done' }],
      },
    ],
    extraRoots: [
      {
        id: 'other-root',
        title: 'Other thread',
        session: 'other-root-session',
        selection: model,
      },
    ],
  });
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  chat.open('other-root');
  chat.selectAgent('agent-1');

  const result = await chat.spawnAgentForRoot({ parentId: 'root', query: 'scope task' });
  assert.equal(result.title, 'scope task');
  assert.equal(result.status, 'running');
  assert.equal(result.parentId, 'root');
  assert.equal(chat.current.id, 'other-root');
  assert.equal(chat.snapshot().selectedAgentId, 'agent-1');
  assert.deepEqual(harness.calls.forks, [['root-session', {}]]);
  assert.equal(harness.calls.prompts.at(-1)[1].text, withRuntimeInstructions('scope task'));
  const agent = chat.agents.find((entry) => entry.id === result.id);
  assert.equal(agent.parentId, 'root');
  assert.equal(agent.origin, 'mcp');
  assert.deepEqual(agent.selection, { ...model, instanceId: 'opencode' });
  const stored = new Store(path);
  assert.equal(stored.load().agents.find((entry) => entry.id === result.id).origin, 'mcp');
  stored.close();
  chat.close();
});

test('spawnAgentForRoot accepts title and validated model override', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [], {
    root: { selection: model },
    rootTurns: [
      {
        id: 'root-turn',
        text: 'completed root work',
        attachments: [],
        status: 'completed',
        created: 1,
        finished: 2,
        items: [{ id: 'x', kind: 'text', text: 'done' }],
      },
    ],
  });
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();

  const result = await chat.spawnAgentForRoot({
    parentId: 'root',
    query: 'override task',
    title: '  Custom   name  ',
    model: { ...model, variant: 'high' },
  });
  assert.equal(result.title, 'Custom name');
  const agent = chat.agents.find((entry) => entry.id === result.id);
  assert.deepEqual(agent.selection, { instanceId: 'opencode', providerID: 'test', id: 'demo', variant: 'high' });
  assert.deepEqual(harness.calls.selects.at(-1), [
    'forked-1',
    { instanceId: 'opencode', providerID: 'test', id: 'demo', variant: 'high' },
  ]);
  chat.close();
});

test('spawnAgentForRoot rejects unknown parent and invalid model without creating records', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [], {
    root: { selection: model },
  });
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();

  await assert.rejects(chat.spawnAgentForRoot({ parentId: 'missing', query: 'x' }), /Thread is unavailable/);
  await assert.rejects(
    chat.spawnAgentForRoot({ parentId: 'root', query: 'x', model: { providerID: 'missing', id: 'none' } }),
    /Choose an available model/,
  );
  assert.equal(chat.agents.length, 0);
  assert.equal(harness.calls.forks.length, 0);
  assert.equal(harness.calls.creates.length, 0);
  assert.equal(harness.calls.prompts.length, 0);
  chat.close();
});

test('agentStatusForRoot reports status, latest visible result, error, and enforces ownership', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(
    path,
    dir,
    [
      {
        id: 'agent-1',
        title: 'Inspect tests',
        session: 'agent-session-1',
        updated: 25,
        turns: [
          {
            id: 'agent-turn-1',
            text: 'Inspect tests',
            attachments: [],
            status: 'completed',
            created: 1,
            finished: 2,
            items: [
              { id: 'r', kind: 'reasoning', text: 'private reasoning' },
              { id: 't', kind: 'text', text: 'Visible result' },
              { id: 'x', kind: 'tool', name: 'bash', status: 'completed' },
            ],
          },
        ],
      },
      {
        id: 'agent-failed',
        title: 'Failed task',
        session: 'agent-session-2',
        updated: 26,
        turns: [
          {
            id: 'agent-turn-2',
            text: 'Failed task',
            attachments: [],
            status: 'failed',
            error: 'boom',
            created: 3,
            finished: 4,
            items: [],
          },
        ],
      },
      {
        id: 'agent-other',
        parentId: 'other-root',
        title: 'Other agent',
        session: 'agent-session-other',
      },
    ],
    {
      extraRoots: [{ id: 'other-root', title: 'Other thread', session: 'other-root-session', selection: model }],
    },
  );
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();

  const status = chat.agentStatusForRoot({ parentId: 'root', agentId: 'agent-1' });
  assert.equal(status.agentId, 'agent-1');
  assert.equal(status.title, 'Inspect tests');
  assert.equal(status.status, 'idle');
  assert.equal(status.busy, false);
  assert.equal(status.latestResult, 'Visible result');
  assert.equal(status.updated, 25);
  assert.equal(status.latestError, undefined);
  assert.equal(JSON.stringify(status).includes('private reasoning'), false);

  const failed = chat.agentStatusForRoot({ parentId: 'root', agentId: 'agent-failed' });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.busy, false);
  assert.equal(failed.latestError, 'boom');
  assert.equal(failed.latestResult, '');

  assert.throws(() => chat.agentStatusForRoot({ parentId: 'root', agentId: 'missing' }), /Agent is unavailable/);
  assert.throws(() => chat.agentStatusForRoot({ parentId: 'root', agentId: 'agent-other' }), /Agent is unavailable/);
  chat.close();
});

test('cancelAgentForRoot stops only the scoped agent run', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', session: 'agent-session-1' }], {
    root: { selection: model },
  });
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'root work', model });
  chat.selectAgent('agent-1');
  await chat.send({ text: 'agent work', model });
  assert.equal(chat.runs.has('root'), true);
  assert.equal(chat.runs.has('agent-1'), true);

  const result = await chat.cancelAgentForRoot({ parentId: 'root', agentId: 'agent-1' });
  assert.equal(result.agentId, 'agent-1');
  assert.equal(result.status, 'stopped');
  assert.equal(result.cancelled, true);
  assert.deepEqual(harness.calls.stops, [['agent-session-1']]);
  assert.equal(chat.runs.has('root'), true);
  assert.equal(chat.runs.has('agent-1'), false);

  const again = await chat.cancelAgentForRoot({ parentId: 'root', agentId: 'agent-1' });
  assert.equal(again.status, 'stopped');
  assert.equal(again.cancelled, false);
  await assert.rejects(chat.cancelAgentForRoot({ parentId: 'other-root', agentId: 'agent-1' }), /Agent is unavailable/);
  chat.close();
});

test('cancelAgentForRoot cancels pending auto-resume without stopping the adapter', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [
    {
      id: 'agent-1',
      session: 'agent-session-1',
      turns: [
        {
          id: 'agent-turn-1',
          text: 'interrupted work',
          attachments: [],
          status: 'interrupted',
          created: 1,
          finished: 2,
          error: 'GolemCode closed before this turn finished.',
          items: [],
        },
      ],
    },
  ]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  assert.equal(chat.resumePendingFor(chat.agentById('agent-1')), true);

  const result = await chat.cancelAgentForRoot({ parentId: 'root', agentId: 'agent-1' });
  assert.equal(result.cancelled, true);
  assert.equal(result.status, 'stopped');
  assert.deepEqual(harness.calls.stops, []);
  assert.equal(chat.resumePendingFor(chat.agentById('agent-1')), false);
  assert.equal(chat.agentById('agent-1').turns[0].status, 'stopped');
  chat.close();
});

test('delegated completion wakes parent independently of Agent Poke and does not duplicate poke', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', title: 'Agent task', session: 'agent-session-1', origin: 'mcp' }], {
    root: { selection: model },
  });
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  chat.setAgentPoke({ enabled: false, autoStart: false });

  await chat.send({ text: 'root work', model });
  chat.selectAgent('agent-1');
  await chat.send({ text: 'agent task', model });
  harness.emit('session.reasoning.delta', {
    sessionID: 'agent-session-1',
    assistantMessageID: 'r',
    ordinal: 0,
    delta: 'secret chain of thought',
  });
  harness.emit('session.text.delta', {
    sessionID: 'agent-session-1',
    assistantMessageID: 'a',
    ordinal: 0,
    delta: 'agent visible result',
  });
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });

  assert.equal(chat.pendingAgentInjections.get('root').length, 1);
  assert.equal(chat.pendingAgentInjections.get('root')[0].kind, 'completion');
  assert.equal(harness.calls.prompts.length, 2);

  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await settleUntil(() => harness.calls.prompts.length === 3 && !chat.pendingAgentInjections.has('root'));
  assert.equal(harness.calls.prompts[2][0], 'root-session');
  const wakeText = harness.calls.prompts[2][1].text;
  assert.match(wakeText, /Delegated agent "agent task" \(agent ID: agent-1\) finished with status completed\./);
  assert.match(wakeText, /What it did:\nagent visible result/);
  assert.match(wakeText, /agent_status/);
  assert.equal(wakeText.includes('secret chain of thought'), false);
  assert.equal(wakeText.includes('Background agent poke'), false);
  assert.equal(chat.pendingAgentInjections.has('root'), false);
  const rootRecord = chat.records.find((record) => record.id === 'root');
  const wakeTurn = rootRecord.turns.at(-1);
  assert.equal(wakeTurn.items[0].kind, 'agent-poke');
  assert.equal(wakeTurn.items[0].agentId, 'agent-1');
  assert.match(wakeTurn.items[0].summary, /\*\*What it did:\*\* agent visible result/);
  assert.equal(wakeTurn.items[0].summary.includes('secret chain of thought'), false);
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });

  chat.setAgentPoke({ enabled: true, autoStart: true });
  chat.selectAgent('agent-1');
  await chat.send({ text: 'second agent task', model });
  harness.emit('session.text.delta', {
    sessionID: 'agent-session-1',
    assistantMessageID: 'a2',
    ordinal: 0,
    delta: 'second result',
  });
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  await settleUntil(() => harness.calls.prompts.length === 5 && !chat.pendingAgentInjections.has('root'));
  assert.equal(harness.calls.prompts[3][0], 'agent-session-1');
  assert.equal(harness.calls.prompts[4][0], 'root-session');
  assert.match(harness.calls.prompts[4][1].text, /Delegated agent "agent task"/);
  assert.equal(harness.calls.prompts[4][1].text.includes('Background agent poke'), false);
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  chat.close();
});

test('delegated completion skips intermediate queued turns', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', title: 'Agent task', session: 'agent-session-1', origin: 'mcp' }], {
    root: { selection: model },
  });
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  chat.selectAgent('agent-1');
  await chat.send({ text: 'first agent task', model });
  await chat.send({ text: 'queued agent task', model, mode: 'queue' });
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  await settleUntil(() => harness.calls.prompts.length === 2);
  assert.equal(harness.calls.prompts[1][0], 'agent-session-1');
  assert.equal(
    harness.calls.prompts.some(([session]) => session === 'root-session'),
    false,
  );
  assert.equal(chat.pendingAgentInjections.has('root'), false);

  harness.emit('session.text.delta', {
    sessionID: 'agent-session-1',
    assistantMessageID: 'a',
    ordinal: 0,
    delta: 'final queued result',
  });
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  await settleUntil(() => harness.calls.prompts.length === 3);
  assert.equal(harness.calls.prompts[2][0], 'root-session');
  assert.match(harness.calls.prompts[2][1].text, /Delegated agent "first agent task"/);
  assert.match(harness.calls.prompts[2][1].text, /final queued result/);
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  chat.close();
});

test('manual takeover suppresses delegated completion wake', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', title: 'Agent task', session: 'agent-session-1', origin: 'mcp' }], {
    root: { selection: model },
  });
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  chat.selectAgent('agent-1');
  await chat.send({ text: 'agent work', model });
  assert.equal(harness.calls.prompts.length, 1);

  const takeover = await chat.handoffAgent('agent-1');
  assert.equal(takeover.queued, false);
  assert.equal(harness.calls.prompts.length, 2);
  assert.equal(harness.calls.prompts[1][0], 'root-session');
  assert.match(harness.calls.prompts[1][1].text, /Handoff from GolemCode agent "agent work"/);
  assert.match(harness.calls.prompts[1][1].text, /Take over from agent "agent work"\.$/);
  assert.equal(harness.calls.prompts[1][1].text.includes('Delegated agent'), false);
  assert.equal(chat.pendingAgentInjections.has('root'), false);
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  chat.close();
});

test('queued completion survives Agent Poke toggles, retries after failure, and drops on removal', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(
    path,
    dir,
    [
      { id: 'agent-1', title: 'Agent task', session: 'agent-session-1', origin: 'mcp' },
      { id: 'agent-2', title: 'Second task', session: 'agent-session-2', origin: 'mcp', created: 21, updated: 22 },
    ],
    { root: { selection: model } },
  );
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'root work', model });
  chat.selectAgent('agent-1');
  await chat.send({ text: 'agent task', model });
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  assert.equal(chat.pendingAgentInjections.get('root').length, 1);
  assert.equal(chat.pendingAgentInjections.get('root')[0].kind, 'completion');
  chat.setAgentPoke({ enabled: false });
  assert.equal(chat.pendingAgentInjections.get('root').length, 1);
  assert.equal(chat.pendingAgentInjections.get('root')[0].kind, 'completion');

  const originalStartTurn = harness.provider.startTurn;
  harness.provider.startTurn = async (input) => {
    const args = [
      input.nativeThreadId,
      { text: input.message.text, ...(input.message.files?.length ? { files: input.message.files } : {}) },
    ];
    harness.calls.prompts.push(args);
    if (args[0] === 'root-session') throw new Error('root unavailable');
    return { messageId: 'msg_dup' };
  };
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await settleUntil(() => chat.error !== undefined && chat.error !== null);
  harness.provider.startTurn = originalStartTurn;
  assert.match(chat.error, /root unavailable/);
  assert.equal(chat.runs.has('root'), false);
  assert.equal(chat.pendingAgentInjections.get('root').length, 1);
  assert.equal(chat.pendingAgentInjections.get('root')[0].kind, 'completion');
  await chat.refresh();
  await settleUntil(() => chat.runs.has('root') && !chat.pendingAgentInjections.has('root'));
  assert.equal(harness.calls.prompts.at(-1)[0], 'root-session');
  assert.match(harness.calls.prompts.at(-1)[1].text, /Delegated agent "agent task"/);
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });

  chat.selectAgent(null);
  await chat.send({ text: 'root work again', model });
  chat.selectAgent('agent-2');
  await chat.send({ text: 'second agent task', model });
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-2' });
  assert.equal(chat.pendingAgentInjections.get('root').length, 1);
  chat.removeAgent('agent-2');
  assert.equal(chat.pendingAgentInjections.has('root'), false);
  const promptsBefore = harness.calls.prompts.length;
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await new Promise((resolveTick) => setTimeout(resolveTick, 10));
  assert.equal(harness.calls.prompts.length, promptsBefore);
  chat.close();
});

test('persisted delegated origin wakes parent after restart resume', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(
    path,
    dir,
    [
      {
        id: 'agent-1',
        title: 'Resumed task',
        session: 'agent-session-1',
        origin: 'mcp',
        turns: [
          {
            id: 'agent-turn-1',
            text: 'interrupted work',
            attachments: [],
            status: 'interrupted',
            created: 1,
            finished: 2,
            error: 'GolemCode closed before this turn finished.',
            items: [],
          },
        ],
      },
    ],
    { root: { selection: model } },
  );
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await settleUntil(() => harness.calls.prompts.length === 1);
  assert.equal(harness.calls.prompts.length, 1);
  assert.equal(harness.calls.prompts[0][0], 'agent-session-1');
  harness.emit('session.text.delta', {
    sessionID: 'agent-session-1',
    assistantMessageID: 'a',
    ordinal: 0,
    delta: 'resumed result',
  });
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  await settleUntil(() => harness.calls.prompts.length === 2);
  assert.equal(harness.calls.prompts[1][0], 'root-session');
  assert.match(harness.calls.prompts[1][1].text, /Delegated agent "Resumed task"/);
  assert.match(harness.calls.prompts[1][1].text, /resumed result/);
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  chat.close();
});

test('failed auto-resume of a delegated agent wakes its parent with a failed completion', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(
    path,
    dir,
    [
      {
        id: 'agent-1',
        title: 'Agent task',
        session: null,
        origin: 'mcp',
        turns: [
          {
            id: 'agent-turn-1',
            text: 'interrupted work',
            attachments: [],
            status: 'interrupted',
            created: 1,
            finished: 2,
            error: 'GolemCode closed before this turn finished.',
            items: [],
          },
        ],
      },
    ],
    { root: { selection: model } },
  );
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await settleUntil(() => harness.calls.prompts.length === 1);
  assert.equal(harness.calls.prompts.length, 1);
  assert.equal(harness.calls.prompts[0][0], 'root-session');
  assert.match(
    harness.calls.prompts[0][1].text,
    /Delegated agent "Agent task" \(agent ID: agent-1\) finished with status failed\./,
  );
  assert.equal(chat.agentById('agent-1').turns[0].status, 'failed');
  assert.equal(chat.agentById('agent-1').turns[0].error, 'The provider could not find this session to continue.');
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  chat.close();
});

test('capped interrupted delegated agent wakes parent after catalog refresh once', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(
    path,
    dir,
    [
      {
        id: 'agent-1',
        title: 'Agent task',
        session: 'agent-session-1',
        origin: 'mcp',
        turns: [
          {
            id: 'agent-turn-1',
            text: 'interrupted work',
            attachments: [],
            status: 'interrupted',
            created: 1,
            finished: 2,
            error: 'GolemCode closed before this turn finished.',
            resumeAttempts: 3,
            items: [],
          },
        ],
      },
    ],
    { root: { selection: model } },
  );
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  assert.equal(chat.agentById('agent-1').turns[0].status, 'failed');
  assert.equal(harness.calls.prompts.length, 0);
  await chat.refresh();
  await settleUntil(() => harness.calls.prompts.length === 1);
  assert.equal(harness.calls.prompts.length, 1);
  assert.equal(harness.calls.prompts[0][0], 'root-session');
  assert.match(
    harness.calls.prompts[0][1].text,
    /Delegated agent "Agent task" \(agent ID: agent-1\) finished with status failed\./,
  );
  assert.match(harness.calls.prompts[0][1].text, /GolemCode closed while resuming this turn too many times\./);
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await chat.refresh();
  await new Promise((resolveTick) => setTimeout(resolveTick, 10));
  assert.equal(harness.calls.prompts.length, 1);
  chat.close();
});

test('cancelling pending delegated auto-resume wakes parent with a stopped completion', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(
    path,
    dir,
    [
      {
        id: 'agent-1',
        title: 'Agent task',
        session: 'agent-session-1',
        origin: 'mcp',
        turns: [
          {
            id: 'agent-turn-1',
            text: 'interrupted work',
            attachments: [],
            status: 'interrupted',
            created: 1,
            finished: 2,
            error: 'GolemCode closed before this turn finished.',
            items: [],
          },
        ],
      },
    ],
    { root: { selection: model } },
  );
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  const result = await chat.cancelAgentForRoot({ parentId: 'root', agentId: 'agent-1' });
  assert.equal(result.cancelled, true);
  assert.equal(result.status, 'stopped');
  assert.equal(harness.calls.prompts.length, 0);
  await chat.refresh();
  await settleUntil(() => harness.calls.prompts.length === 1);
  assert.equal(harness.calls.prompts.length, 1);
  assert.equal(harness.calls.prompts[0][0], 'root-session');
  assert.match(
    harness.calls.prompts[0][1].text,
    /Delegated agent "Agent task" \(agent ID: agent-1\) finished with status stopped\./,
  );
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  chat.close();
});

test('manual takeover of a pending delegated auto-resume suppresses its stopped wake', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(
    path,
    dir,
    [
      {
        id: 'agent-1',
        title: 'Agent task',
        session: 'agent-session-1',
        origin: 'mcp',
        turns: [
          {
            id: 'agent-turn-1',
            text: 'interrupted work',
            attachments: [],
            status: 'interrupted',
            created: 1,
            finished: 2,
            error: 'GolemCode closed before this turn finished.',
            items: [{ id: 'x', kind: 'text', text: 'partial work' }],
          },
        ],
      },
    ],
    { root: { selection: model } },
  );
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  chat.models = [{ ...model, variants: [], images: true }];
  const result = await chat.handoffAgent('agent-1');
  assert.equal(result.queued, false);
  assert.equal(harness.calls.prompts.length, 1);
  assert.equal(harness.calls.prompts[0][0], 'root-session');
  assert.match(harness.calls.prompts[0][1].text, /Handoff from GolemCode agent "Agent task"/);
  assert.equal(harness.calls.prompts[0][1].text.includes('Delegated agent'), false);
  assert.equal(chat.pendingAgentInjections.has('root'), false);
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await chat.refresh();
  await new Promise((resolveTick) => setTimeout(resolveTick, 10));
  assert.equal(harness.calls.prompts.length, 1);
  chat.close();
});

test('removeAgent deletes idle agent, calls adapter.remove, and returns selected view to root', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', session: 'agent-session-1' }]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  chat.selectAgent('agent-1');
  assert.equal(chat.snapshot().activeAgent.id, 'agent-1');
  chat.removeAgent('agent-1');
  assert.equal(chat.snapshot().selectedAgentId, null);
  assert.equal(chat.snapshot().activeAgent, null);
  assert.deepEqual(chat.snapshot().agents, []);
  assert.deepEqual(harness.calls.removes, ['agent-session-1']);
  const stored = new Store(path);
  assert.deepEqual(stored.load().agents, []);
  stored.close();
  chat.close();
});

test('removeAgent ignores provider removeThread failures while cleaning up', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', session: 'agent-session-1' }]);
  const harness = makeHarness({ removeError: new Error('remove failed') });
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  chat.removeAgent('agent-1');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(harness.calls.removes, ['agent-session-1']);
  assert.deepEqual(chat.snapshot().agents, []);
  chat.close();
});

test('removeAgentForRoot deletes scoped idle agent and rejects running and cross-root agents', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(
    path,
    dir,
    [
      { id: 'agent-1', title: 'Scoped task', session: 'agent-session-1' },
      { id: 'agent-other', parentId: 'other-root', title: 'Other task', session: 'agent-session-other' },
    ],
    { extraRoots: [{ id: 'other-root', session: 'other-root-session', selection: model }] },
  );
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();

  assert.throws(() => chat.removeAgentForRoot({ parentId: 'root', agentId: 'agent-other' }), /Agent is unavailable/);
  assert.throws(() => chat.removeAgentForRoot({ parentId: 'root', agentId: 'missing' }), /Agent is unavailable/);

  chat.selectAgent('agent-1');
  await chat.send({ text: 'agent work', model });
  assert.throws(() => chat.removeAgentForRoot({ parentId: 'root', agentId: 'agent-1' }), /Stop the running agent/);
  await chat.stopAgent('agent-1');
  const title = chat.agentById('agent-1').title;
  const result = chat.removeAgentForRoot({ parentId: 'root', agentId: 'agent-1' });
  assert.deepEqual(result, { agentId: 'agent-1', title, removed: true });
  assert.equal(chat.snapshot().selectedAgentId, null);
  assert.deepEqual(chat.snapshot().agents, []);
  assert.deepEqual(harness.calls.removes, ['agent-session-1']);
  const stored = new Store(path);
  assert.deepEqual(
    stored.load().agents.map((agent) => agent.id),
    ['agent-other'],
  );
  stored.close();
  chat.close();
});

test('handoffAgent takes over a running agent by stopping it and continuing in the root thread', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', title: 'Inspect tests', session: 'agent-session-1' }]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.pick({ ...model, variant: 'high' });
  await chat.setPermission('supervised');
  harness.calls.selects.length = 0;
  harness.calls.permissions.length = 0;

  chat.selectAgent('agent-1');
  await chat.send({ text: 'Fix the parser test', model });
  await chat.send({ text: 'queued agent follow-up', model, mode: 'queue' });
  harness.emit('session.text.delta', {
    sessionID: 'agent-session-1',
    assistantMessageID: 'a1',
    ordinal: 0,
    delta: 'Parser fix is halfway done.',
  });
  harness.emit('session.reasoning.delta', {
    sessionID: 'agent-session-1',
    assistantMessageID: 'r1',
    ordinal: 0,
    delta: 'private chain of thought',
  });
  harness.emit('session.tool.input.started', {
    sessionID: 'agent-session-1',
    id: 'call_1',
    name: 'bash',
  });
  harness.emit('session.tool.called', {
    sessionID: 'agent-session-1',
    id: 'call_1',
    input: { command: 'npm test' },
  });

  const result = await chat.handoffAgent('agent-1');
  assert.deepEqual(result, { id: 'agent-1', title: 'Fix the parser test', queued: false });
  assert.deepEqual(harness.calls.stops, [['agent-session-1']]);
  assert.equal(chat.snapshot().selectedAgentId, null);
  assert.equal(chat.snapshot().activeAgent, null);
  assert.equal(chat.runs.has('root'), true);
  assert.equal(harness.calls.prompts.length, 2);
  assert.equal(harness.calls.prompts[1][0], 'root-session');
  const rootText = harness.calls.prompts[1][1].text;
  assert.match(rootText, /Handoff from GolemCode agent "Fix the parser test" \(agent ID: agent-1\)\./);
  assert.match(rootText, /The user stopped this agent to take over its work in the main thread\./);
  assert.match(rootText, /Original task:\nFix the parser test/);
  assert.match(rootText, /Parser fix is halfway done\./);
  assert.match(rootText, /- bash \[stopped\]/);
  assert.match(rootText, /npm test/);
  assert.equal(rootText.includes('private chain of thought'), false);
  assert.match(rootText, /\n\nTake over from agent "Fix the parser test"\.$/);
  assert.deepEqual(harness.calls.selects.at(-1), [
    'root-session',
    { instanceId: 'opencode', providerID: 'test', id: 'demo', variant: 'high' },
  ]);
  assert.deepEqual(harness.calls.permissions.at(-1), ['root-session', 'supervised']);

  const snapshot = chat.snapshot();
  const agent = snapshot.agents.find((entry) => entry.id === 'agent-1');
  assert.equal(agent.status, 'stopped');
  assert.equal(agent.busy, false);
  assert.equal(snapshot.busy, true);
  assert.equal(chat.agentById('agent-1').queueHeld, true);
  const rootTurn = snapshot.current.turns.at(-1);
  assert.equal(rootTurn.text, 'Take over from agent "Fix the parser test".');

  const stored = new Store(path);
  const loaded = stored.load();
  assert.equal(loaded.agents.length, 1);
  assert.equal(loaded.agents[0].turns[0].status, 'stopped');
  assert.equal(loaded.records[0].turns.at(-1).text, 'Take over from agent "Fix the parser test".');
  stored.close();
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  chat.close();
});

test('handoffAgent refers a finished agent without stopping or deleting it', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [
    {
      id: 'agent-1',
      title: 'Inspect tests',
      session: 'agent-session-1',
      turns: [
        {
          id: 'turn-1',
          text: 'Inspect the tests',
          status: 'completed',
          created: 1,
          finished: 5,
          items: [
            { id: 't1', kind: 'text', text: 'Found two failures and fixed one.' },
            {
              id: 'tool1',
              kind: 'tool',
              name: 'bash',
              status: 'completed',
              input: { command: 'npm test' },
              output: 'ok',
            },
          ],
        },
      ],
    },
  ]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  chat.selectAgent('agent-1');
  const result = await chat.handoffAgent('agent-1');
  assert.deepEqual(result, { id: 'agent-1', title: 'Inspect tests', queued: false });
  assert.deepEqual(harness.calls.stops, []);
  assert.deepEqual(harness.calls.removes, []);
  assert.equal(chat.snapshot().selectedAgentId, null);
  assert.equal(harness.calls.prompts.length, 1);
  assert.equal(harness.calls.prompts[0][0], 'root-session');
  const text = harness.calls.prompts[0][1].text;
  assert.match(text, /This agent has finished and is no longer running\./);
  assert.match(text, /Found two failures and fixed one\./);
  assert.match(text, /\n\nAgent "Inspect tests" has finished\. Review and continue from its handoff\.$/);
  const agent = chat.snapshot().agents.find((entry) => entry.id === 'agent-1');
  assert.equal(agent.status, 'idle');
  assert.equal(chat.agentById('agent-1').turns[0].status, 'completed');
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  chat.close();
});

test('handoffAgent queues behind a busy root, prioritizes root queue, and flushes when idle', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', title: 'Inspect tests', session: 'agent-session-1' }]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'root busy', model });
  await chat.send({ text: 'queued root message', model, mode: 'queue' });
  chat.selectAgent('agent-1');
  await chat.send({ text: 'agent task', model });
  harness.emit('session.text.delta', {
    sessionID: 'agent-session-1',
    assistantMessageID: 'a1',
    ordinal: 0,
    delta: 'agent progress',
  });

  const result = await chat.handoffAgent('agent-1');
  assert.equal(result.queued, true);
  assert.deepEqual(harness.calls.stops, [['agent-session-1']]);
  assert.equal(harness.calls.prompts.length, 2);
  assert.equal(chat.pendingAgentInjections.get('root').length, 1);
  assert.equal(chat.snapshot().selectedAgentId, null);

  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await settleUntil(() => harness.calls.prompts.length === 3);
  assert.equal(harness.calls.prompts[2][0], 'root-session');
  assert.equal(harness.calls.prompts[2][1].text, withRuntimeInstructions('queued root message'));
  assert.equal(chat.pendingAgentInjections.get('root').length, 1);
  assert.equal(chat.runs.has('root'), true);

  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await settleUntil(() => harness.calls.prompts.length === 4);
  assert.equal(harness.calls.prompts[3][0], 'root-session');
  assert.match(harness.calls.prompts[3][1].text, /Handoff from GolemCode agent "agent task"/);
  assert.match(harness.calls.prompts[3][1].text, /agent progress/);
  assert.equal(chat.pendingAgentInjections.has('root'), false);
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  chat.close();
});

test('handoffAgent queues behind root pending auto-resume and flushes when root resume is stopped', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', title: 'Inspect tests', session: 'agent-session-1' }]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  chat.selectAgent('agent-1');
  await chat.send({ text: 'agent task', model });
  harness.emit('session.text.delta', {
    sessionID: 'agent-session-1',
    assistantMessageID: 'a1',
    ordinal: 0,
    delta: 'pending resume takeover work',
  });
  chat.pendingResumes.add('root');
  const result = await chat.handoffAgent('agent-1');
  assert.equal(result.queued, true);
  assert.equal(chat.pendingAgentInjections.get('root').length, 1);
  assert.equal(harness.calls.prompts.length, 1);
  await chat.stop();
  await settleUntil(() => harness.calls.prompts.length === 2);
  assert.equal(chat.pendingResumes.has('root'), false);
  assert.equal(chat.pendingAgentInjections.has('root'), false);
  assert.equal(harness.calls.prompts[1][0], 'root-session');
  assert.match(harness.calls.prompts[1][1].text, /pending resume takeover work/);
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  chat.close();
});

test('handoffAgent rejects invalid state before stopping or mutating anything', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [
    {
      id: 'agent-1',
      session: 'agent-session-1',
      turns: [
        {
          id: 'turn-1',
          text: 'Finished task',
          status: 'completed',
          created: 1,
          finished: 2,
          items: [{ id: 't1', kind: 'text', text: 'Done.' }],
        },
      ],
    },
    { id: 'agent-2', session: 'agent-session-2' },
  ]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await assert.rejects(chat.handoffAgent('missing'), /Agent is unavailable/);
  await assert.rejects(chat.handoffAgent('agent-2'), /This agent has no work to hand off/);
  chat.runs.set('agent-1', { kind: 'compaction' });
  await assert.rejects(chat.handoffAgent('agent-1'), /Wait for the agent to finish compacting/);
  chat.runs.delete('agent-1');
  chat.models = [];
  await assert.rejects(chat.handoffAgent('agent-1'), /Choose an available model for the main thread/);
  assert.deepEqual(harness.calls.stops, []);
  assert.deepEqual(harness.calls.removes, []);
  assert.equal(chat.snapshot().agents.length, 2);
  chat.close();
});

test('handoffAgent leaves the agent stopped and clears the root run when starting root fails', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', title: 'Inspect tests', session: 'agent-session-1' }]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  chat.selectAgent('agent-1');
  await chat.send({ text: 'agent task', model });
  const originalStartTurn = harness.provider.startTurn;
  harness.provider.startTurn = async (input) => {
    const args = [
      input.nativeThreadId,
      { text: input.message.text, ...(input.message.files?.length ? { files: input.message.files } : {}) },
    ];
    harness.calls.prompts.push(args);
    throw new Error('root prompt failed');
  };
  await assert.rejects(chat.handoffAgent('agent-1'), /root prompt failed/);
  harness.provider.startTurn = originalStartTurn;
  assert.equal(chat.agentById('agent-1').turns.at(-1).status, 'stopped');
  assert.equal(
    chat.snapshot().agents.some((entry) => entry.id === 'agent-1'),
    true,
  );
  assert.equal(chat.runs.has('root'), false);
  assert.equal(chat.records.find((record) => record.id === 'root').turns.length, 0);
  assert.deepEqual(harness.calls.removes, []);
  chat.close();
});

test('handoffAgent cancels a pending agent auto-resume before taking over', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [
    {
      id: 'agent-1',
      title: 'Inspect tests',
      session: 'agent-session-1',
      turns: [
        {
          id: 'turn-1',
          text: 'Continue the interrupted work',
          status: 'interrupted',
          created: 1,
          finished: 2,
          error: 'GolemCode closed before this turn finished.',
          items: [{ id: 'x1', kind: 'text', text: 'partial resumed work' }],
        },
      ],
    },
  ]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  chat.models = [{ ...model, variants: [], images: true }];
  assert.equal(chat.resumePendingFor(chat.agentById('agent-1')), true);
  assert.equal(chat.snapshot().agents[0].status, 'running');
  assert.equal(chat.snapshot().agents[0].busy, true);
  const result = await chat.handoffAgent('agent-1');
  assert.deepEqual(result, { id: 'agent-1', title: 'Inspect tests', queued: false });
  assert.equal(chat.pendingResumes.has('agent-1'), false);
  assert.deepEqual(harness.calls.stops, []);
  assert.equal(chat.agentById('agent-1').turns[0].status, 'stopped');
  assert.equal(chat.agentById('agent-1').queueHeld, true);
  assert.equal(chat.runs.has('root'), true);
  assert.equal(harness.calls.prompts.length, 1);
  assert.equal(harness.calls.prompts[0][0], 'root-session');
  assert.match(harness.calls.prompts[0][1].text, /partial resumed work/);
  assert.match(harness.calls.prompts[0][1].text, /\n\nTake over from agent "Inspect tests"\.$/);
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  chat.close();
});

test('Agent Poke settings default on, persist partial updates, and reject invalid values', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir);
  const chat = new Chat(makeHarness().adapter, path, dir);
  await chat.init();
  await chat.refresh();
  assert.deepEqual(chat.snapshot().agentPoke, { enabled: true, autoStart: true });
  chat.setAgentPoke({ enabled: false });
  assert.deepEqual(chat.snapshot().agentPoke, { enabled: false, autoStart: false });
  chat.setAgentPoke({ autoStart: false });
  assert.deepEqual(chat.snapshot().agentPoke, { enabled: false, autoStart: false });
  chat.setAgentPoke({ enabled: true, autoStart: true });
  assert.deepEqual(chat.snapshot().agentPoke, { enabled: true, autoStart: true });
  chat.setAgentPoke({ enabled: false });
  assert.deepEqual(chat.snapshot().agentPoke, { enabled: false, autoStart: false });
  assert.throws(() => chat.setAgentPoke('yes'), /Invalid Agent Poke setting/);
  assert.throws(() => chat.setAgentPoke([]), /Invalid Agent Poke setting/);
  assert.throws(() => chat.setAgentPoke({ autoStart: 'no' }), /Invalid Agent Poke setting/);
  chat.close();

  const reopened = new Chat(makeHarness().adapter, path, dir);
  await reopened.init();
  assert.deepEqual(reopened.snapshot().agentPoke, { enabled: false, autoStart: false });
  reopened.close();
});

test('completed agent auto-pokes the idle main thread with a compact indicator turn', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', session: 'agent-session-1' }]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  chat.selectAgent('agent-1');
  await chat.send({ text: 'Inspect tests', model });
  harness.emit('session.text.delta', {
    sessionID: 'agent-session-1',
    assistantMessageID: 'a1',
    ordinal: 0,
    delta: 'Fixed parser test and verified suite.',
  });
  harness.emit('session.reasoning.delta', {
    sessionID: 'agent-session-1',
    assistantMessageID: 'r1',
    ordinal: 0,
    delta: 'secret chain of thought',
  });
  harness.emit('session.tool.input.started', {
    sessionID: 'agent-session-1',
    id: 'call_1',
    name: 'edit',
  });
  harness.emit('session.tool.called', {
    sessionID: 'agent-session-1',
    id: 'call_1',
    input: { path: 'parser.test.js' },
  });
  harness.emit('session.tool.success', {
    sessionID: 'agent-session-1',
    id: 'call_1',
    content: [{ type: 'text', text: 'patched' }],
  });
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  await settleUntil(() => harness.calls.prompts.length === 2);
  const rootPrompt = harness.calls.prompts[1];
  assert.equal(rootPrompt[0], 'root-session');
  assert.match(rootPrompt[1].text, /Background agent poke from "Inspect tests" \(agent ID: agent-1\)\./);
  assert.match(rootPrompt[1].text, /What it did:\nFixed parser test and verified suite\./);
  assert.match(rootPrompt[1].text, /Tools used: edit/);
  assert.match(rootPrompt[1].text, /Agent "Inspect tests" finished in the background\.$/);
  assert.equal(rootPrompt[1].text.includes('secret chain of thought'), false);

  const snapshot = chat.snapshot();
  assert.equal(snapshot.selectedAgentId, 'agent-1');
  assert.equal(snapshot.busy, false);
  assert.equal(snapshot.agents[0].status, 'idle');
  assert.equal(snapshot.agents[0].pokeUnseen, false);
  assert.equal(chat.runs.has('root'), true);
  const rootRecord = chat.records.find((record) => record.id === 'root');
  const pokeTurn = rootRecord.turns.at(-1);
  assert.equal(pokeTurn.text, 'Agent "Inspect tests" finished in the background.');
  assert.equal(pokeTurn.items[0].kind, 'agent-poke');
  assert.equal(pokeTurn.items[0].agentId, 'agent-1');
  assert.equal(pokeTurn.items[0].title, 'Inspect tests');
  assert.match(pokeTurn.items[0].summary, /^\*\*Original task:\*\* Inspect tests/);
  assert.match(pokeTurn.items[0].summary, /\*\*What it did:\*\* Fixed parser test and verified suite\./);
  assert.match(pokeTurn.items[0].summary, /\*\*Tools used:\*\* `edit`/);
  assert.equal(pokeTurn.items[0].summary.includes('secret chain of thought'), false);

  const stored = new Store(path);
  const loaded = stored.load();
  assert.equal(loaded.records[0].turns.at(-1).items[0].kind, 'agent-poke');
  assert.match(loaded.records[0].turns.at(-1).items[0].summary, /\*\*What it did:\*\* Fixed parser test/);
  assert.equal(loaded.agents.length, 1);
  stored.close();
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  chat.close();
});

test('Auto-start off shimmers finished background agents instead of poking and clears on review/settings', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', session: 'agent-session-1' }]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  chat.setAgentPoke({ autoStart: false });
  chat.selectAgent('agent-1');
  await chat.send({ text: 'background task', model });
  chat.selectAgent(null);
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  assert.equal(harness.calls.prompts.length, 1);
  let snapshot = chat.snapshot();
  assert.equal(snapshot.agents[0].status, 'idle');
  assert.equal(snapshot.agents[0].pokeUnseen, true);
  assert.equal(snapshot.agentPoke.autoStart, false);
  chat.selectAgent('agent-1');
  snapshot = chat.snapshot();
  assert.equal(snapshot.agents[0].pokeUnseen, false);

  await chat.send({ text: 'second background task', model });
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  assert.equal(chat.snapshot().agents[0].pokeUnseen, false);

  await chat.send({ text: 'third background task', model });
  chat.selectAgent(null);
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  assert.equal(chat.snapshot().agents[0].pokeUnseen, true);
  chat.setAgentPoke({ autoStart: true });
  assert.equal(chat.snapshot().agents[0].pokeUnseen, false);
  chat.close();
});

test('Agent Poke off disables auto-poke and shimmer while manual handoff still works', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', session: 'agent-session-1' }]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  chat.setAgentPoke({ enabled: false, autoStart: false });
  chat.selectAgent('agent-1');
  await chat.send({ text: 'Inspect tests', model });
  chat.selectAgent(null);
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  assert.equal(harness.calls.prompts.length, 1);
  assert.equal(chat.snapshot().agents[0].pokeUnseen, false);
  const result = await chat.handoffAgent('agent-1');
  assert.equal(result.queued, false);
  assert.equal(harness.calls.prompts.length, 2);
  assert.match(harness.calls.prompts[1][1].text, /Agent "Inspect tests" has finished/);
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  chat.close();
});

test('agent poke waits for busy root and queued root messages to finish first', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', session: 'agent-session-1' }]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'root busy', model });
  await chat.send({ text: 'queued root message', model, mode: 'queue' });
  chat.selectAgent('agent-1');
  await chat.send({ text: 'agent task', model });
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  assert.equal(harness.calls.prompts.length, 2);
  assert.equal(chat.pendingAgentInjections.get('root').length, 1);

  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await settleUntil(() => harness.calls.prompts.length === 3);
  assert.equal(harness.calls.prompts[2][1].text, withRuntimeInstructions('queued root message'));
  assert.equal(chat.pendingAgentInjections.get('root').length, 1);

  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await settleUntil(() => harness.calls.prompts.length === 4);
  assert.match(harness.calls.prompts[3][1].text, /Background agent poke from "agent task"/);
  assert.equal(chat.pendingAgentInjections.has('root'), false);
  await settleUntil(
    () => chat.records.find((record) => record.id === 'root')?.turns.at(-1)?.items?.[0]?.kind === 'agent-poke',
  );
  const pokeTurn = chat.records.find((record) => record.id === 'root').turns.at(-1);
  assert.match(pokeTurn.items[0].summary, /^\*\*Original task:\*\* agent task/);
  assert.match(pokeTurn.items[0].summary, /\*\*What it did:\*\* _\(no visible output\)_/);
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  chat.close();
});

test('agent poke waits for queued agent follow-ups and skips failed or stopped endings', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', session: 'agent-session-1' }]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  chat.selectAgent('agent-1');
  await chat.send({ text: 'first agent task', model });
  await chat.send({ text: 'queued agent task', model, mode: 'queue' });
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  await settleUntil(() => harness.calls.prompts.length === 2);
  assert.equal(harness.calls.prompts[1][1].text, withRuntimeInstructions('queued agent task'));
  assert.equal(
    harness.calls.prompts.some(([session]) => session === 'root-session'),
    false,
  );
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  await settleUntil(() => harness.calls.prompts.length === 3);
  assert.equal(harness.calls.prompts[2][0], 'root-session');
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });

  await chat.send({ text: 'will fail', model });
  harness.emit('session.execution.failed', {
    sessionID: 'agent-session-1',
    error: { message: 'agent failed' },
  });
  assert.equal(chat.snapshot().agents[0].status, 'failed');
  await chat.send({ text: 'will stop', model });
  await chat.stopAgent('agent-1');
  assert.equal(chat.snapshot().agents[0].status, 'stopped');
  assert.equal(harness.calls.prompts.filter(([session]) => session === 'root-session').length, 1);
  chat.close();
});

test('agent poke targets the parent root after switching to another chat', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  const { project } = seedWorkspace(path, dir, [{ id: 'agent-1', session: 'agent-session-1' }]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  chat.selectAgent('agent-1');
  await chat.send({ text: 'agent task', model });
  chat.newChat(project.id);
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  await settleUntil(() => harness.calls.prompts.length === 2);
  assert.equal(harness.calls.prompts[1][0], 'root-session');
  assert.match(harness.calls.prompts[1][1].text, /Background agent poke/);
  assert.equal(chat.runs.has('root'), true);
  assert.equal(chat.snapshot().activeAgent, null);
  assert.equal(chat.snapshot().current.turns.length, 0);
  assert.equal(chat.store.getMeta('current_chat'), chat.current.id);
  assert.equal(chat.records.find((record) => record.id === 'root').title, 'Main thread');
  assert.equal(
    chat.snapshot().history.some((record) => record.id === 'root'),
    true,
  );
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  chat.close();
});

test('queued agent poke delivery failure reports chat.error without crashing', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', session: 'agent-session-1' }]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'root busy', model });
  chat.selectAgent('agent-1');
  await chat.send({ text: 'agent task', model });
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  assert.equal(chat.pendingAgentInjections.get('root').length, 1);
  const originalStartTurn = harness.provider.startTurn;
  harness.provider.startTurn = async (input) => {
    const args = [
      input.nativeThreadId,
      { text: input.message.text, ...(input.message.files?.length ? { files: input.message.files } : {}) },
    ];
    harness.calls.prompts.push(args);
    if (args[0] === 'root-session') throw new Error('root unavailable');
    return { messageId: 'msg_dup' };
  };
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await settleUntil(() => chat.runs.has('root') === false && chat.error !== undefined && chat.error !== null);
  harness.provider.startTurn = originalStartTurn;
  assert.match(chat.error, /root unavailable/);
  assert.equal(chat.runs.has('root'), false);
  assert.equal(chat.pendingAgentInjections.get('root').length, 1);
  assert.equal(chat.snapshot().agents.length, 1);
  await chat.refresh();
  await settleUntil(() => harness.calls.prompts.length === 3 && !chat.pendingAgentInjections.has('root'));
  assert.equal(harness.calls.prompts[2][0], 'root-session');
  assert.equal(chat.pendingAgentInjections.has('root'), false);
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  chat.close();
});

test('queued pokes are dropped when Agent Poke changes or the agent is removed', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', session: 'agent-session-1' }]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'root busy', model });
  chat.selectAgent('agent-1');
  await chat.send({ text: 'agent task', model });
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  assert.equal(chat.pendingAgentInjections.get('root').length, 1);
  chat.setAgentPoke({ enabled: false });
  assert.equal(chat.pendingAgentInjections.has('root'), false);
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await new Promise((resolveTick) => setTimeout(resolveTick, 10));
  assert.equal(harness.calls.prompts.length, 2);

  // Auto-start off converts a queued poke into the done shimmer.
  chat.selectAgent(null);
  chat.setAgentPoke({ enabled: true, autoStart: true });
  await chat.send({ text: 'root busy again', model });
  chat.selectAgent('agent-1');
  await chat.send({ text: 'second agent task', model });
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  assert.equal(chat.pendingAgentInjections.get('root').length, 1);
  chat.selectAgent(null);
  chat.setAgentPoke({ autoStart: false });
  assert.equal(chat.pendingAgentInjections.has('root'), false);
  assert.equal(chat.snapshot().agents[0].pokeUnseen, true);
  assert.equal(harness.calls.prompts.length, 4);
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await new Promise((resolveTick) => setTimeout(resolveTick, 10));
  assert.equal(harness.calls.prompts.length, 4);

  // Removing an idle agent drops its queued poke/pending face reference.
  chat.setAgentPoke({ autoStart: true });
  await chat.send({ text: 'root busy third', model });
  chat.selectAgent('agent-1');
  await chat.send({ text: 'third agent task', model });
  harness.emit('session.execution.succeeded', { sessionID: 'agent-session-1' });
  assert.equal(chat.pendingAgentInjections.get('root').length, 1);
  chat.selectAgent(null);
  chat.removeAgent('agent-1');
  assert.equal(chat.pendingAgentInjections.has('root'), false);
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  await new Promise((resolveTick) => setTimeout(resolveTick, 10));
  assert.equal(harness.calls.prompts.filter(([session]) => session === 'root-session').length, 3);
  chat.close();
});

test('handoffAgent waits for an in-flight agent prompt to stop before snapshotting', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, 'chats.db');
  seedWorkspace(path, dir, [{ id: 'agent-1', title: 'Inspect tests', session: 'agent-session-1' }]);
  const harness = makeHarness();
  const chat = new Chat(harness.adapter, path, dir);
  await chat.init();
  await chat.refresh();
  chat.selectAgent('agent-1');
  const originalStartTurn = harness.provider.startTurn;
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  harness.provider.startTurn = async (input) => {
    if (input.nativeThreadId === 'agent-session-1' && input.message.text.includes('in-flight agent work')) {
      harness.calls.prompts.push([input.nativeThreadId, { text: input.message.text }]);
      await gate;
      return { messageId: 'msg_agent_inflight' };
    }
    return originalStartTurn(input);
  };
  const sending = chat.send({ text: 'in-flight agent work', model });
  await settleUntil(() => harness.calls.prompts.length === 1);
  let settled = false;
  const takeover = chat.handoffAgent('agent-1').then((result) => {
    settled = true;
    return result;
  });
  await new Promise((resolveTick) => setTimeout(resolveTick, 20));
  assert.equal(settled, false);
  assert.equal(harness.calls.prompts.length, 1);
  release();
  await sending;
  const result = await takeover;
  assert.equal(result.queued, false);
  assert.equal(harness.calls.prompts.length, 2);
  assert.equal(harness.calls.prompts[1][0], 'root-session');
  assert.match(harness.calls.prompts[1][1].text, /in-flight agent work/);
  assert.match(harness.calls.prompts[1][1].text, /\n\nTake over from agent "in-flight agent work"\.$/);
  assert.deepEqual(harness.calls.stops, [['agent-session-1']]);
  assert.equal(chat.agentById('agent-1').turns[0].status, 'stopped');
  harness.emit('session.execution.succeeded', { sessionID: 'root-session' });
  chat.close();
});
