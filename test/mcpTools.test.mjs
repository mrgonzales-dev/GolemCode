import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Chat } from '../src/engine/chat/index.mjs';
import { withRuntimeInstructions } from '../src/engine/chat/runtimeInstructions.mjs';
import { McpService, mcpServerName } from '../src/engine/mcp/index.mjs';
import { registerMcpTools } from '../src/engine/mcp/tools.mjs';
import { Store } from '../src/engine/storage/index.mjs';
import { createProviderHarness } from './helpers/providerHarness.mjs';

const tokenOf = (config) => config.authorizationHeader.replace(/^Bearer\s+/, '');

async function rpc(service, token, message) {
  const response = await fetch(service.endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify(message),
  });
  return { status: response.status, body: await response.json() };
}

test('update_thread_summary is root-only and delegates to the caller chat without awaiting', async (t) => {
  const service = new McpService();
  await service.start();
  t.after(() => service.close());
  const calls = [];
  registerMcpTools(service, {
    chat: {
      requestThreadSummaryUpdate(chatId) {
        calls.push(chatId);
        return { status: 'started', title: 'Old title', summary: 'Old summary', requestId: 'req-1' };
      },
    },
  });
  const root = await service.ensureCredential({ conversationId: 'root-chat', directory: '/work', role: 'root' });
  const agent = await service.ensureCredential({
    conversationId: 'agent-chat',
    rootChatId: 'root-chat',
    directory: '/work',
    role: 'agent',
  });
  const rootList = await rpc(service, tokenOf(root), { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.deepEqual(
    rootList.body.result.tools.map((tool) => tool.name),
    ['update_thread_summary', 'spawn_agent', 'agent_status', 'agent_cancel', 'agent_remove'],
  );
  const agentList = await rpc(service, tokenOf(agent), { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(agentList.body.result.tools, []);

  const called = await rpc(service, tokenOf(root), {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'update_thread_summary', arguments: { chatId: 'other-chat' } },
  });
  assert.deepEqual(JSON.parse(called.body.result.content[0].text), {
    chatId: 'root-chat',
    status: 'started',
    title: 'Old title',
    summary: 'Old summary',
    requestId: 'req-1',
  });
  assert.deepEqual(calls, ['root-chat']);
  const denied = await rpc(service, tokenOf(agent), {
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'update_thread_summary', arguments: {} },
  });
  assert.equal(denied.body.error.code, -32602);
});

test('update_thread_summary returns immediately while real chat generation updates title and summary', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-mcp-summary-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const model = { providerID: 'test', id: 'demo' };
  const store = new Store(path);
  const project = { id: randomUUID(), title: 'Work', workspaceRoot: dir, created: 1, updated: 1 };
  store.saveProject(project);
  store.saveChat({
    id: 'root',
    projectId: project.id,
    directory: dir,
    title: 'Main thread',
    titleSource: 'initial',
    updated: 10,
    created: 10,
    session: 'root-session',
    selection: model,
  });
  store.saveTurn(
    'root',
    {
      id: 't1',
      text: 'Fix login',
      attachments: [],
      status: 'completed',
      created: 1,
      finished: 2,
      items: [{ id: 'x', kind: 'text', text: 'Fixed login retry.' }],
    },
    0,
  );
  store.setCurrent('root');
  store.setCurrentProject(project.id);
  store.close();

  let resolveText;
  const harness = createProviderHarness({
    models: [{ ...model, name: 'Demo', variants: [], images: false }],
  });
  harness.state.generatedText = () =>
    new Promise((resolve) => {
      resolveText = resolve;
    });
  const chat = new Chat(harness.registry, path, dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();

  const service = new McpService();
  await service.start();
  t.after(() => service.close());
  registerMcpTools(service, { chat });
  const root = await service.ensureCredential({ conversationId: 'root', directory: dir, role: 'root' });
  const called = await rpc(service, tokenOf(root), {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'update_thread_summary', arguments: {} },
  });
  const payload = JSON.parse(called.body.result.content[0].text);
  assert.equal(payload.chatId, 'root');
  assert.equal(payload.status, 'started');
  assert.equal(chat.snapshot().summaryRegenerating, true);
  await until(() => typeof resolveText === 'function');
  resolveText(JSON.stringify({ summary: 'The user is fixing login retry.', title: 'Login retry fix' }));
  await until(() => chat.snapshot().current.title === 'Login retry fix');
  assert.equal(chat.snapshot().current.summary, 'The user is fixing login retry.');
  assert.equal(chat.snapshot().summaryRegenerating, false);
});

async function until(predicate, timeout = 1000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeout) throw new Error('timed out waiting for regeneration');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('agent MCP tools derive parent from credential scope and validate arguments', async (t) => {
  const service = new McpService();
  await service.start();
  t.after(() => service.close());
  const calls = [];
  registerMcpTools(service, {
    chat: {
      requestThreadSummaryUpdate() {
        return { status: 'started', title: '', summary: '', requestId: 'r' };
      },
      async spawnAgentForRoot(input) {
        calls.push(['spawn', input]);
        return { id: 'a1', title: input.title || 'Task', status: 'running', parentId: input.parentId };
      },
      agentStatusForRoot(input) {
        calls.push(['status', input]);
        return {
          agentId: input.agentId,
          title: 'Task',
          status: 'idle',
          busy: false,
          latestResult: 'done',
          updated: 5,
        };
      },
      async cancelAgentForRoot(input) {
        calls.push(['cancel', input]);
        return { agentId: input.agentId, title: 'Task', status: 'stopped', cancelled: true };
      },
      removeAgentForRoot(input) {
        calls.push(['remove', input]);
        return { agentId: input.agentId, title: 'Task', removed: true };
      },
    },
  });
  const root = await service.ensureCredential({ conversationId: 'root-chat', directory: '/work', role: 'root' });
  const agent = await service.ensureCredential({
    conversationId: 'agent-chat',
    rootChatId: 'root-chat',
    directory: '/work',
    role: 'agent',
  });

  const listed = await rpc(service, tokenOf(root), { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const spawnTool = listed.body.result.tools.find((tool) => tool.name === 'spawn_agent');
  assert.deepEqual(spawnTool.inputSchema.required, ['task']);
  assert.equal(spawnTool.inputSchema.additionalProperties, false);
  assert.equal(
    listed.body.result.tools.some((tool) => tool.name === 'agent_message'),
    false,
  );
  const agentList = await rpc(service, tokenOf(agent), { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(agentList.body.result.tools, []);

  const spawned = await rpc(service, tokenOf(root), {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: {
      name: 'spawn_agent',
      arguments: {
        task: 'do it',
        title: 'Scope task',
        model: { providerID: 'test', id: 'demo', variant: 'high' },
        chatId: 'other-chat',
      },
    },
  });
  assert.deepEqual(JSON.parse(spawned.body.result.content[0].text), {
    agentId: 'a1',
    title: 'Scope task',
    status: 'running',
    parentId: 'root-chat',
  });
  assert.deepEqual(calls[0], [
    'spawn',
    {
      parentId: 'root-chat',
      query: 'do it',
      title: 'Scope task',
      model: { providerID: 'test', id: 'demo', variant: 'high' },
    },
  ]);

  const status = await rpc(service, tokenOf(root), {
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'agent_status', arguments: { agentId: 'a1' } },
  });
  assert.deepEqual(JSON.parse(status.body.result.content[0].text), {
    agentId: 'a1',
    title: 'Task',
    status: 'idle',
    busy: false,
    latestResult: 'done',
    updated: 5,
  });
  assert.deepEqual(calls[1], ['status', { parentId: 'root-chat', agentId: 'a1' }]);

  const cancelled = await rpc(service, tokenOf(root), {
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'agent_cancel', arguments: { agentId: 'a1' } },
  });
  assert.deepEqual(JSON.parse(cancelled.body.result.content[0].text), {
    agentId: 'a1',
    title: 'Task',
    status: 'stopped',
    cancelled: true,
  });
  assert.deepEqual(calls[2], ['cancel', { parentId: 'root-chat', agentId: 'a1' }]);

  const removed = await rpc(service, tokenOf(root), {
    jsonrpc: '2.0',
    id: 12,
    method: 'tools/call',
    params: { name: 'agent_remove', arguments: { agentId: 'a1' } },
  });
  assert.deepEqual(JSON.parse(removed.body.result.content[0].text), {
    agentId: 'a1',
    title: 'Task',
    removed: true,
  });
  assert.deepEqual(calls[3], ['remove', { parentId: 'root-chat', agentId: 'a1' }]);

  for (const args of [{}, { task: '   ' }]) {
    const invalid = await rpc(service, tokenOf(root), {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'spawn_agent', arguments: args },
    });
    assert.equal(invalid.body.result.isError, true);
    assert.match(invalid.body.result.content[0].text, /non-empty task/);
  }
  const tooLong = await rpc(service, tokenOf(root), {
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/call',
    params: { name: 'spawn_agent', arguments: { task: 'x'.repeat(64_001) } },
  });
  assert.equal(tooLong.body.result.isError, true);
  assert.match(tooLong.body.result.content[0].text, /64,000/);
  const blankTitle = await rpc(service, tokenOf(root), {
    jsonrpc: '2.0',
    id: 8,
    method: 'tools/call',
    params: { name: 'spawn_agent', arguments: { task: 'x', title: '  ' } },
  });
  assert.equal(blankTitle.body.result.isError, true);
  assert.match(blankTitle.body.result.content[0].text, /title/i);
  const badModel = await rpc(service, tokenOf(root), {
    jsonrpc: '2.0',
    id: 9,
    method: 'tools/call',
    params: { name: 'spawn_agent', arguments: { task: 'x', model: 'demo' } },
  });
  assert.equal(badModel.body.result.isError, true);
  assert.match(badModel.body.result.content[0].text, /model/i);
  for (const name of ['agent_status', 'agent_cancel', 'agent_remove']) {
    const missing = await rpc(service, tokenOf(root), {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name, arguments: {} },
    });
    assert.equal(missing.body.result.isError, true);
    assert.match(missing.body.result.content[0].text, /agentId/);
  }
  const denied = await rpc(service, tokenOf(agent), {
    jsonrpc: '2.0',
    id: 11,
    method: 'tools/call',
    params: { name: 'spawn_agent', arguments: { task: 'nested' } },
  });
  assert.equal(denied.body.error.code, -32602);
});

test('spawn_agent through real McpService and Chat runs from an active parent turn and wakes parent on completion', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-mcp-agents-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'chats.db');
  const model = { providerID: 'test', id: 'demo' };
  const project = { id: randomUUID(), title: 'Work', workspaceRoot: dir, created: 1, updated: 1 };
  const store = new Store(path);
  store.saveProject(project);
  store.saveChat({
    id: 'root',
    projectId: project.id,
    directory: dir,
    title: 'Main thread',
    updated: 10,
    created: 10,
    session: 'root-session',
    selection: model,
  });
  store.saveTurn(
    'root',
    {
      id: 'turn-1',
      text: 'earlier task',
      attachments: [],
      status: 'completed',
      created: 1,
      finished: 2,
      items: [{ id: 'x', kind: 'text', text: 'earlier result' }],
    },
    0,
  );
  store.setCurrent('root');
  store.setCurrentProject(project.id);
  store.close();

  const mcpAuth = new Map();
  const harness = createProviderHarness({
    models: [{ ...model, name: 'Demo', variants: ['high'], images: true }],
    capabilities: { mcp: true },
  });
  harness.state.startTurnHook = (input) => {
    if (input.mcpServer) mcpAuth.set(input.mcpServer.name, input.mcpServer.headers.Authorization);
  };
  const calls = {
    get forks() {
      return harness.calls.forkThread.map((input) => [
        input.sourceNativeThreadId,
        input.before ? { before: input.before } : {},
      ]);
    },
    get prompts() {
      return harness.calls.startTurn.map((input) => [
        input.nativeThreadId,
        {
          text: input.message.text,
          ...(input.message.files?.length ? { files: input.message.files } : {}),
        },
      ]);
    },
    get stops() {
      return harness.calls.stop.map((input) => [input.nativeThreadId]);
    },
    get removes() {
      return harness.calls.removeThread.map((input) => [input.nativeThreadId]);
    },
  };

  const service = new McpService();
  await service.start();
  t.after(() => service.close());
  const chat = new Chat(harness.registry, path, dir, () => {}, service);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  chat.setAgentPoke({ enabled: false });
  registerMcpTools(service, { chat });
  let childId = null;
  let secondChildId = null;
  const emit = (type, data = {}) => {
    const threadId =
      data.sessionID === 'root-session'
        ? 'root'
        : data.sessionID === 'forked-1'
          ? childId
          : data.sessionID === 'forked-2'
            ? secondChildId
            : null;
    if (!threadId) return;
    if (type === 'session.execution.succeeded') {
      harness.emit('turn.completed', { status: 'completed' }, { threadId });
    } else if (type === 'session.text.delta') {
      harness.emit(
        'text.delta',
        { textId: `${data.assistantMessageID}:${data.ordinal ?? 0}`, delta: data.delta },
        { threadId },
      );
    }
  };

  await chat.send({ text: 'root active task', model });
  const rootToken = mcpAuth.get(mcpServerName('root')).replace(/^Bearer\s+/, '');

  const spawned = await rpc(service, rootToken, {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'spawn_agent',
      arguments: {
        task: 'child task',
        title: 'Delegated child',
        model: { ...model, variant: 'high' },
      },
    },
  });
  const child = JSON.parse(spawned.body.result.content[0].text);
  childId = child.agentId;
  assert.equal(child.title, 'Delegated child');
  assert.equal(child.status, 'running');
  assert.equal(child.parentId, 'root');
  assert.equal(typeof child.agentId, 'string');
  assert.equal(chat.runs.has('root'), true);
  assert.deepEqual(calls.forks, [['root-session', { before: 'msg_1' }]]);
  assert.equal(calls.prompts.length, 2);
  assert.equal(calls.prompts[1][0], 'forked-1');
  assert.match(calls.prompts[1][1].text, /Parent request:\nroot active task/);
  assert.ok(calls.prompts[1][1].text.endsWith('Your task:\n\nchild task'));
  const childRecord = chat.agents.find((agent) => agent.id === child.agentId);
  assert.equal(childRecord.origin, 'mcp');
  assert.equal(childRecord.parentId, 'root');
  assert.deepEqual(childRecord.selection, { instanceId: 'opencode', providerID: 'test', id: 'demo', variant: 'high' });

  const status = await rpc(service, rootToken, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'agent_status', arguments: { agentId: child.agentId } },
  });
  const runningStatus = JSON.parse(status.body.result.content[0].text);
  assert.equal(runningStatus.status, 'running');
  assert.equal(runningStatus.busy, true);
  assert.equal(runningStatus.latestResult, '');

  const runningRemove = await rpc(service, rootToken, {
    jsonrpc: '2.0',
    id: 20,
    method: 'tools/call',
    params: { name: 'agent_remove', arguments: { agentId: child.agentId } },
  });
  assert.equal(runningRemove.body.result.isError, true);
  assert.match(runningRemove.body.result.content[0].text, /Stop the running agent before removing it/);
  assert.equal(
    chat.snapshot().agents.some((agent) => agent.id === child.agentId),
    true,
  );

  const second = await rpc(service, rootToken, {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'spawn_agent', arguments: { task: 'cancel me' } },
  });
  const secondChild = JSON.parse(second.body.result.content[0].text);
  secondChildId = secondChild.agentId;
  assert.equal(secondChild.status, 'running');
  assert.equal(calls.prompts.length, 3);
  const cancelled = await rpc(service, rootToken, {
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'agent_cancel', arguments: { agentId: secondChild.agentId } },
  });
  const cancelResult = JSON.parse(cancelled.body.result.content[0].text);
  assert.equal(cancelResult.status, 'stopped');
  assert.equal(cancelResult.cancelled, true);
  assert.deepEqual(calls.stops, [['forked-2']]);
  assert.equal(chat.runs.has('root'), true);
  assert.equal(chat.pendingAgentInjections.get('root').length, 1);
  assert.equal(chat.pendingAgentInjections.get('root')[0].kind, 'completion');

  emit('session.execution.succeeded', { sessionID: 'root-session' });
  await until(() => calls.prompts.length === 4 && !chat.pendingAgentInjections.has('root'));
  assert.equal(calls.prompts[3][0], 'root-session');
  assert.ok(calls.prompts[3][1].text.startsWith(withRuntimeInstructions('Delegated agent "cancel me"')));
  assert.match(calls.prompts[3][1].text, /finished with status stopped/);
  emit('session.execution.succeeded', { sessionID: 'root-session' });

  emit('session.text.delta', {
    sessionID: 'forked-1',
    assistantMessageID: 'child-a',
    ordinal: 0,
    delta: 'child finished result',
  });
  emit('session.execution.succeeded', { sessionID: 'forked-1' });
  await until(() => calls.prompts.length === 5 && !chat.pendingAgentInjections.has('root'));
  assert.equal(calls.prompts[4][0], 'root-session');
  assert.ok(calls.prompts[4][1].text.startsWith(withRuntimeInstructions('Delegated agent "Delegated child"')));
  assert.match(calls.prompts[4][1].text, /child finished result/);
  const finished = await rpc(service, rootToken, {
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'agent_status', arguments: { agentId: child.agentId } },
  });
  const finishedStatus = JSON.parse(finished.body.result.content[0].text);
  assert.equal(finishedStatus.status, 'idle');
  assert.equal(finishedStatus.busy, false);
  assert.equal(finishedStatus.latestResult, 'child finished result');
  const removed = await rpc(service, rootToken, {
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: { name: 'agent_remove', arguments: { agentId: child.agentId } },
  });
  assert.deepEqual(JSON.parse(removed.body.result.content[0].text), {
    agentId: child.agentId,
    title: 'Delegated child',
    removed: true,
  });
  assert.equal(
    chat.snapshot().agents.some((agent) => agent.id === child.agentId),
    false,
  );
  assert.deepEqual(calls.removes, [['forked-1']]);
});

test('browser MCP tools share project state across agents and isolate other projects', async (t) => {
  const service = new McpService();
  t.after(() => service.close());
  const chat = {
    projects: [{ id: 'alpha' }, { id: 'beta' }],
    currentProjectId: 'beta',
    browserStates: new Map(),
    requestThreadSummaryUpdate() {},
    persist() {},
    emit() {},
  };
  registerMcpTools(service, {
    chat,
    browser: {
      status: () => 'unloaded',
      read: (projectId, tab) => ({ projectId, url: tab.url }),
    },
  });
  const root = await service.ensureCredential({ conversationId: 'root', projectId: 'alpha', directory: '/alpha' });
  const child = await service.ensureCredential({
    conversationId: 'child',
    rootChatId: 'root',
    projectId: 'alpha',
    directory: '/alpha',
  });
  const other = await service.ensureCredential({ conversationId: 'other', projectId: 'beta', directory: '/beta' });
  const unscoped = await service.ensureCredential({ conversationId: 'unscoped', directory: '/work' });
  const call = async (credential, name, args = {}) => {
    const { body } = await rpc(service, tokenOf(credential), {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    return body.error ?? (body.result.isError ? body.result : JSON.parse(body.result.content[0].text));
  };
  const { body } = await rpc(service, tokenOf(child), { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const tools = body.result.tools.map(({ name }) => name);
  assert.ok(tools.includes('browser_status'));
  assert.ok(tools.includes('browser_click'));
  assert.ok(!tools.includes('spawn_agent'));

  const opened = await call(child, 'browser_new_tab', { url: 'http://localhost:3000' });
  const tabId = opened.activeTabId;
  const status = await call(root, 'browser_status');
  assert.deepEqual(status, opened);
  assert.deepEqual(
    status.tools.map(({ name }) => name),
    tools,
  );
  assert.equal(status.selectedInDesktop, false);
  assert.equal(status.panelOpen, true);
  assert.equal(chat.currentProjectId, 'beta');
  assert.deepEqual(await call(root, 'browser_read'), { projectId: 'alpha', url: 'http://localhost:3000/' });
  assert.equal((await call(other, 'browser_close_tab', { tabId })).isError, true);
  assert.equal(
    (await call(other, 'browser_navigate', { url: 'https://example.com', projectId: 'alpha' })).isError,
    true,
  );
  assert.equal((await call(root, 'browser_navigate', { url: 'file:///etc/passwd' })).isError, true);
  assert.equal((await call(other, 'browser_status')).tabs[0].status, 'empty');
  assert.equal((await call(unscoped, 'browser_status')).code, -32602);
  chat.projects.shift();
  assert.equal((await call(child, 'browser_status')).code, -32602);
});
