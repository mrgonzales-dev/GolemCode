import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Chat } from '../src/engine/chat/index.mjs';
import { McpService, mcpServerName } from '../src/engine/mcp/index.mjs';
import { registerMcpTools } from '../src/engine/mcp/tools.mjs';
import { Store } from '../src/engine/storage/index.mjs';

const tokenOf = (config) => config.authorizationHeader.replace(/^Bearer\s+/, '');

async function rpc(service, token, message) {
  const response = await fetch(service.endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify(message),
  });
  return { status: response.status, body: await response.json() };
}

test('regenerate_summary is root-only and delegates to the caller chat without awaiting', async (t) => {
  const service = new McpService();
  await service.start();
  t.after(() => service.close());
  const calls = [];
  registerMcpTools(service, {
    chat: {
      requestSummaryRegeneration(chatId) {
        calls.push(chatId);
        return { status: 'started', summary: 'Old summary', requestId: 'req-1' };
      },
      requestTitleRegeneration() {
        return { status: 'started', title: 'Old title', requestId: 'req-1' };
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
    ['regenerate_summary', 'regenerate_title', 'spawn_agent', 'agent_status', 'agent_cancel', 'agent_remove'],
  );
  const agentList = await rpc(service, tokenOf(agent), { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(agentList.body.result.tools, []);

  const called = await rpc(service, tokenOf(root), {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'regenerate_summary', arguments: { chatId: 'other-chat' } },
  });
  assert.deepEqual(JSON.parse(called.body.result.content[0].text), {
    chatId: 'root-chat',
    status: 'started',
    summary: 'Old summary',
    requestId: 'req-1',
  });
  assert.deepEqual(calls, ['root-chat']);
  const denied = await rpc(service, tokenOf(agent), {
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'regenerate_summary', arguments: {} },
  });
  assert.equal(denied.body.error.code, -32602);
});

test('regenerate_summary returns immediately while real chat generation is pending and updates the summary', async (t) => {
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
  const adapter = {
    async catalog() {
      return { version: '2.6.4', models: [model] };
    },
    async connectEvents() {
      return { close() {} };
    },
    async create() {
      return 'native';
    },
    async select() {},
    async setPermissions() {},
    async active() {
      return false;
    },
    async prompt() {},
    async reply() {},
    async stop() {},
    async generateText() {
      return new Promise((resolve) => {
        resolveText = resolve;
      });
    },
  };
  const chat = new Chat(adapter, path, dir);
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
    params: { name: 'regenerate_summary', arguments: {} },
  });
  const payload = JSON.parse(called.body.result.content[0].text);
  assert.equal(payload.chatId, 'root');
  assert.equal(payload.status, 'started');
  assert.equal(chat.snapshot().summaryRegenerating, true);
  resolveText('The user is fixing login retry.');
  await new Promise((resolveTick) => setTimeout(resolveTick, 10));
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

test('regenerate_title is root-only and delegates to the caller chat without awaiting', async (t) => {
  const service = new McpService();
  await service.start();
  t.after(() => service.close());
  const calls = [];
  registerMcpTools(service, {
    chat: {
      requestTitleRegeneration(chatId) {
        calls.push(chatId);
        return { status: 'started', title: 'Old title', requestId: 'req-1' };
      },
      requestSummaryRegeneration() {
        return { status: 'started', summary: 'Old summary', requestId: 'req-1' };
      },
    },
  });
  const root = await service.ensureCredential({
    conversationId: 'root-chat',
    directory: '/work',
    role: 'root',
  });
  const agent = await service.ensureCredential({
    conversationId: 'agent-chat',
    rootChatId: 'root-chat',
    directory: '/work',
    role: 'agent',
  });
  const rootList = await rpc(service, tokenOf(root), { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.deepEqual(
    rootList.body.result.tools.map((tool) => tool.name),
    ['regenerate_summary', 'regenerate_title', 'spawn_agent', 'agent_status', 'agent_cancel', 'agent_remove'],
  );
  const agentList = await rpc(service, tokenOf(agent), { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(agentList.body.result.tools, []);

  const called = await rpc(service, tokenOf(root), {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'regenerate_title', arguments: { chatId: 'other-chat' } },
  });
  assert.deepEqual(JSON.parse(called.body.result.content[0].text), {
    chatId: 'root-chat',
    status: 'started',
    title: 'Old title',
    requestId: 'req-1',
  });
  assert.deepEqual(calls, ['root-chat']);
  const denied = await rpc(service, tokenOf(agent), {
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'regenerate_title', arguments: {} },
  });
  assert.equal(denied.body.error.code, -32602);
});

test('regenerate_title returns started immediately and updates the real chat asynchronously', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-mcp-title-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let resolveTitle;
  const pendingTitle = new Promise((resolve) => {
    resolveTitle = resolve;
  });
  const model = { providerID: 'test', id: 'demo' };
  let listener;
  const adapter = {
    async catalog() {
      return { version: '2.6.4', models: [model] };
    },
    async connectEvents(fn) {
      listener = fn;
      return { close() {} };
    },
    async create() {
      return 'native';
    },
    async select() {},
    async setPermissions() {},
    async active() {
      return false;
    },
    async prompt() {},
    async reply() {},
    async stop() {},
    async remove() {},
    generateText: () => pendingTitle,
  };
  const service = new McpService();
  await service.start();
  t.after(() => service.close());
  const chat = new Chat(adapter, join(dir, 'chats.db'), dir);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  chat.setAgentPoke({ enabled: false });
  registerMcpTools(service, { chat });
  const emit = (type, data) => listener({ type, id: randomUUID(), data });

  await chat.send({ text: 'Fix login', model });
  const id = chat.snapshot().current.id;
  chat.rename(id, 'Manual title');
  emit('session.text.ended', { sessionID: 'native', assistantMessageID: 'a1', ordinal: 0, text: 'Fixed login' });
  emit('session.execution.succeeded', { sessionID: 'native' });
  await until(() => chat.snapshot().busy === false);

  const root = await service.ensureCredential({ conversationId: id, directory: dir, role: 'root' });
  const called = await rpc(service, tokenOf(root), {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'regenerate_title', arguments: {} },
  });
  const started = JSON.parse(called.body.result.content[0].text);
  assert.equal(started.chatId, id);
  assert.equal(started.status, 'started');
  assert.equal(chat.snapshot().history.find((record) => record.id === id).titleRegenerating, true);
  assert.equal(chat.records.find((record) => record.id === id).title, 'Manual title');

  resolveTitle('New MCP title');
  await until(() => chat.records.find((record) => record.id === id).title === 'New MCP title');
  const entry = chat.snapshot().history.find((record) => record.id === id);
  assert.equal(entry.titleRegenerating, false);
  assert.equal(chat.records.find((record) => record.id === id).titleSource, 'generated');
});

test('agent MCP tools derive parent from credential scope and validate arguments', async (t) => {
  const service = new McpService();
  await service.start();
  t.after(() => service.close());
  const calls = [];
  registerMcpTools(service, {
    chat: {
      requestSummaryRegeneration() {
        return { status: 'started', summary: '', requestId: 'r' };
      },
      requestTitleRegeneration() {
        return { status: 'started', title: '', requestId: 'r' };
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

  const listeners = new Set();
  const calls = { creates: [], forks: [], prompts: [], stops: [], removes: [] };
  const mcpAuth = new Map();
  const adapter = {
    async catalog() {
      return { version: '2.6.4', models: [{ ...model, variants: ['high'], images: true }] };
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
      return `native-${calls.creates.length}`;
    },
    async fork(sessionID, input = {}) {
      calls.forks.push([sessionID, input]);
      return `forked-${calls.forks.length}`;
    },
    async remove(...args) {
      calls.removes.push(args);
    },
    async select() {},
    async setPermissions() {},
    async active() {
      return false;
    },
    async prompt(...args) {
      calls.prompts.push(args);
      return { data: { id: `msg_${calls.prompts.length}` } };
    },
    async steer() {},
    async cancelInbox() {},
    async reply() {},
    async stop(...args) {
      calls.stops.push(args);
    },
    async compact() {},
    async session() {
      return {};
    },
    async ensureMcpServer({ name, headers }) {
      mcpAuth.set(name, headers.Authorization);
    },
    async removeMcpServer() {},
  };

  const service = new McpService();
  await service.start();
  t.after(() => service.close());
  const chat = new Chat(adapter, path, dir, () => {}, service);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  chat.setAgentPoke({ enabled: false });
  registerMcpTools(service, { chat });
  const emit = (type, data = {}) => {
    for (const listener of [...listeners]) listener({ type, id: randomUUID(), data });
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
  assert.equal(child.title, 'Delegated child');
  assert.equal(child.status, 'running');
  assert.equal(child.parentId, 'root');
  assert.equal(typeof child.agentId, 'string');
  assert.equal(chat.runs.has('root'), true);
  assert.deepEqual(calls.forks, [['root-session', { before: 'msg_1' }]]);
  assert.equal(calls.prompts.length, 2);
  assert.equal(calls.prompts[1][0], 'forked-1');
  assert.match(calls.prompts[1][1].text, /Parent request:\nroot active task/);
  assert.match(calls.prompts[1][1].text, /Your task:\n\nchild task$/);
  const childRecord = chat.agents.find((agent) => agent.id === child.agentId);
  assert.equal(childRecord.origin, 'mcp');
  assert.equal(childRecord.parentId, 'root');
  assert.deepEqual(childRecord.selection, { providerID: 'test', id: 'demo', variant: 'high' });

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
  assert.match(calls.prompts[3][1].text, /^Delegated agent "cancel me"/);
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
  assert.match(calls.prompts[4][1].text, /^Delegated agent "Delegated child"/);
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
