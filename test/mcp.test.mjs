import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Chat } from '../src/engine/chat/index.mjs';
import { McpService } from '../src/engine/mcp/index.mjs';
import { ProviderRegistry } from '../src/engine/providers/registry.mjs';
import { createProviderHarness } from './helpers/providerHarness.mjs';

const model = { providerID: 'test', id: 'demo' };

async function startService(t, options = {}) {
  const service = new McpService(options);
  await service.start();
  t.after(() => service.close());
  return service;
}

function tokenOf(config) {
  const header = typeof config === 'string' ? config : config.authorizationHeader;
  return header.replace(/^Bearer\s+/, '');
}

async function rawPost(service, token, message, headers = {}) {
  return fetch(service.endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...headers,
    },
    body: typeof message === 'string' ? message : JSON.stringify(message),
  });
}

async function rpc(service, token, message) {
  const response = await rawPost(service, token, message);
  const text = await response.text();
  return { status: response.status, text, body: text ? JSON.parse(text) : undefined };
}

test('MCP server authenticates scoped credentials and exposes an empty tool catalog', async (t) => {
  const service = await startService(t, { version: '9.9.9' });
  const rootInput = {
    conversationId: 'chat-1',
    rootChatId: 'chat-1',
    projectId: 'project-1',
    directory: '/work/one',
    role: 'root',
  };
  const first = await service.ensureCredential(rootInput);
  assert.match(first.serverName, /^golemcode-[0-9a-f]{16}$/);
  assert.equal(first.endpoint, service.endpoint);
  assert.equal(first.directory, '/work/one');
  assert.match(first.authorizationHeader, /^Bearer /);

  const again = await service.ensureCredential(rootInput);
  assert.equal(again.serverName, first.serverName);
  assert.equal(again.authorizationHeader, first.authorizationHeader);

  const second = await service.ensureCredential({
    conversationId: 'agent-1',
    rootChatId: 'chat-1',
    projectId: 'project-1',
    directory: '/work/one',
    role: 'agent',
  });
  assert.notEqual(second.serverName, first.serverName);
  assert.notEqual(second.authorizationHeader, first.authorizationHeader);

  const token = tokenOf(first);
  assert.deepEqual(
    { ...service.resolveToken(token) },
    { conversationId: 'chat-1', rootChatId: 'chat-1', projectId: 'project-1', directory: '/work/one', role: 'root' },
  );
  assert.equal((await rawPost(service, null, {})).status, 401);
  assert.equal((await rawPost(service, token, {}, { origin: 'http://example.test' })).status, 403);
  assert.equal((await fetch(service.endpoint, { headers: { authorization: 'Bearer ' + token } })).status, 405);

  const init = await rpc(service, token, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
  });
  assert.equal(init.status, 200);
  assert.equal(init.body.result.protocolVersion, '2025-11-25');
  assert.deepEqual(init.body.result.capabilities, { tools: {} });
  assert.deepEqual(init.body.result.serverInfo, { name: 'GolemCode', version: '9.9.9' });

  const notification = await rawPost(service, token, {
    jsonrpc: '2.0',
    method: 'notifications/initialized',
  });
  assert.equal(notification.status, 202);
  assert.equal(await notification.text(), '');

  const list = await rpc(service, token, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(list.body.result, { tools: [] });

  const ping = await rpc(service, token, { jsonrpc: '2.0', id: 3, method: 'ping' });
  assert.deepEqual(ping.body.result, {});

  const unknownMethod = await rpc(service, token, { jsonrpc: '2.0', id: 4, method: 'resources/list' });
  assert.equal(unknownMethod.body.error.code, -32601);

  const unknownTool = await rpc(service, token, {
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'missing', arguments: {} },
  });
  assert.equal(unknownTool.body.error.code, -32602);
  assert.match(unknownTool.body.error.message, /Unknown tool: missing/);

  const invalidJson = await rawPost(service, token, '{');
  assert.equal(invalidJson.status, 400);
  assert.equal((await invalidJson.json()).error.code, -32700);

  const batch = await rpc(service, token, [
    { jsonrpc: '2.0', id: 6, method: 'ping' },
    { jsonrpc: '2.0', id: 7, method: 'tools/list' },
  ]);
  assert.equal(batch.body.length, 2);
  assert.deepEqual(batch.body[1].result, { tools: [] });

  const removed = service.revoke('chat-1');
  assert.deepEqual(removed, { serverName: first.serverName, directory: '/work/one' });
  assert.equal(service.resolveToken(token), undefined);
  assert.equal((await rawPost(service, token, { jsonrpc: '2.0', id: 8, method: 'ping' })).status, 401);
});

test('MCP server exposes registered tools by scope and dispatches calls with caller identity', async (t) => {
  const service = await startService(t);
  service.registerTool({
    name: 'echo',
    description: 'Echo text back with the caller conversation.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    available: (scope) => scope.role === 'root',
    handle: async (args, scope) => ({ text: args.text, conversationId: scope.conversationId }),
  });
  service.registerTool({
    name: 'fail',
    description: 'Always fails.',
    inputSchema: { type: 'object', properties: {} },
    handle: async () => {
      throw new Error('tool exploded');
    },
  });
  assert.throws(() => service.registerTool({ name: 'echo', description: 'x', handle() {} }), /already registered/);
  assert.throws(() => service.registerTool({ name: 'bad name', description: 'x', handle() {} }), /1-64/);
  assert.throws(() => service.registerTool({ name: 'no-handle', description: 'x' }), /handle/);

  const root = await service.ensureCredential({ conversationId: 'root-chat', directory: '/work', role: 'root' });
  const agent = await service.ensureCredential({
    conversationId: 'agent-chat',
    rootChatId: 'root-chat',
    directory: '/work',
    role: 'agent',
  });
  const rootToken = tokenOf(root);
  const agentToken = tokenOf(agent);

  const rootList = await rpc(service, rootToken, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.deepEqual(
    rootList.body.result.tools.map((tool) => tool.name),
    ['echo', 'fail'],
  );
  const agentList = await rpc(service, agentToken, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.deepEqual(
    agentList.body.result.tools.map((tool) => tool.name),
    ['fail'],
  );

  const called = await rpc(service, rootToken, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'echo', arguments: { text: 'hi' } },
  });
  assert.deepEqual(JSON.parse(called.body.result.content[0].text), { text: 'hi', conversationId: 'root-chat' });

  const denied = await rpc(service, agentToken, {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'echo', arguments: { text: 'hi' } },
  });
  assert.equal(denied.body.error.code, -32602);
  assert.match(denied.body.error.message, /Unknown tool: echo/);

  const failed = await rpc(service, rootToken, {
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'fail', arguments: {} },
  });
  assert.equal(failed.body.result.isError, true);
  assert.match(failed.body.result.content[0].text, /tool exploded/);

  const badArgs = await rpc(service, rootToken, {
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'echo', arguments: [] },
  });
  assert.equal(badArgs.body.error.code, -32602);
});

function chatHarness(options = {}) {
  const harness = createProviderHarness({
    models: [{ ...model, name: 'Demo', variants: [], images: false }],
    capabilities: { mcp: options.mcp ?? true },
  });
  const calls = {
    order: [],
    get mcpEnsure() {
      return harness.calls.startTurn.map((input) => input.mcpServer).filter(Boolean);
    },
    get mcpRemove() {
      return harness.calls.removeMcpServer.map((input) => ({ name: input.name, directory: input.directory }));
    },
    get prompts() {
      return harness.calls.startTurn.map((input) => [input.nativeThreadId, { text: input.message.text }]);
    },
    get removes() {
      return harness.calls.removeThread;
    },
  };
  harness.state.startTurnHook = (input) => {
    if (input.mcpServer) calls.order.push('ensureMcp:' + input.mcpServer.name);
    calls.order.push('prompt:' + input.nativeThreadId);
  };
  return {
    adapter: harness.registry,
    registry: harness.registry,
    harness,
    calls,
    emit(type, data = {}) {
      if (type === 'session.execution.succeeded') {
        harness.emit('turn.completed', { status: 'completed' }, data);
      }
    },
  };
}

test('Chat registers MCP servers per conversation with role-scoped credentials and revokes on delete', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-mcp-chat-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const service = new McpService();
  await service.start();
  t.after(() => service.close());
  const harness = chatHarness();
  const chat = new Chat(harness.adapter, join(dir, 'chats.db'), dir, () => {}, service);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  chat.setAgentPoke({ enabled: false });

  await chat.send({ text: 'root work', model });
  const rootId = chat.snapshot().current.id;
  assert.equal(harness.calls.mcpEnsure.length, 1);
  const rootConfig = harness.calls.mcpEnsure[0];
  assert.match(rootConfig.name, /^golemcode-[0-9a-f]{16}$/);
  assert.equal(rootConfig.url, service.endpoint);
  assert.equal(rootConfig.directory, dir);
  assert.match(rootConfig.headers.Authorization, /^Bearer /);
  assert.deepEqual(
    { ...service.resolveToken(tokenOf(rootConfig.headers.Authorization)) },
    {
      conversationId: rootId,
      rootChatId: rootId,
      projectId: chat.snapshot().current.projectId,
      directory: dir,
      role: 'root',
    },
  );
  assert.deepEqual(harness.calls.order.slice(0, 2), ['ensureMcp:' + rootConfig.name, 'prompt:native']);

  harness.emit('session.execution.succeeded');
  assert.equal(chat.snapshot().busy, false);

  const agentResult = await chat.spawnAgent({ query: 'help out', model });
  assert.equal(harness.calls.mcpEnsure.length, 2);
  const agentConfig = harness.calls.mcpEnsure[1];
  assert.notEqual(agentConfig.name, rootConfig.name);
  assert.equal(agentConfig.directory, dir);
  assert.deepEqual(
    { ...service.resolveToken(tokenOf(agentConfig.headers.Authorization)) },
    {
      conversationId: agentResult.id,
      rootChatId: rootId,
      projectId: chat.snapshot().current.projectId,
      directory: dir,
      role: 'agent',
    },
  );
  assert.deepEqual(harness.calls.order.slice(2), ['ensureMcp:' + agentConfig.name, 'prompt:forked-1']);
  harness.emit('session.execution.succeeded');
  assert.equal(chat.snapshot().agents[0].status, 'idle');

  chat.removeAgent(agentResult.id);
  assert.equal(service.resolveToken(tokenOf(agentConfig.headers.Authorization)), undefined);
  assert.deepEqual(harness.calls.mcpRemove, [{ name: agentConfig.name, directory: dir }]);

  chat.remove(rootId);
  assert.equal(service.resolveToken(tokenOf(rootConfig.headers.Authorization)), undefined);
  assert.deepEqual(harness.calls.mcpRemove.at(-1), { name: rootConfig.name, directory: dir });
});

test('Chat omits MCP descriptors when provider capability mcp is false and ignores MCP setup failures', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-mcp-chat-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const service = new McpService();
  await service.start();
  t.after(() => service.close());

  const disabled = chatHarness({ mcp: false });
  const chat = new Chat(disabled.adapter, join(dir, 'disabled.db'), dir, () => {}, service);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'no mcp', model });
  assert.equal(disabled.calls.mcpEnsure.length, 0);
  assert.equal('mcpServer' in disabled.harness.calls.startTurn[0], false);

  const failing = chatHarness();
  failing.harness.provider.capabilities = { ...failing.harness.provider.capabilities, mcp: true };
  const broken = {
    async ensureCredential() {
      throw new Error('mcp down');
    },
    revoke() {
      return undefined;
    },
  };
  const fallback = new Chat(failing.adapter, join(dir, 'fallback.db'), dir, () => {}, broken);
  t.after(() => fallback.close());
  await fallback.init();
  await fallback.refresh();
  await fallback.send({ text: 'still works', model });
  assert.equal(failing.calls.mcpEnsure.length, 0);
  assert.equal(failing.harness.calls.startTurn.length, 1);
  assert.equal('mcpServer' in failing.harness.calls.startTurn[0], false);
});

test('Chat releases MCP server config on the matching provider instance only', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-mcp-chat-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const service = new McpService();
  await service.start();
  t.after(() => service.close());
  const one = createProviderHarness({
    instanceId: 'one',
    models: [{ ...model, name: 'Demo', variants: [], images: false }],
  });
  const two = createProviderHarness({
    instanceId: 'two',
    models: [{ ...model, providerID: 'other', id: 'other-demo', name: 'Other', variants: [], images: false }],
  });
  const registry = new ProviderRegistry([one.provider, two.provider]);
  const chat = new Chat(registry, join(dir, 'chats.db'), dir, () => {}, service);
  t.after(() => chat.close());
  await chat.init();
  await chat.refresh();
  await chat.send({ text: 'root work', model: { ...model, instanceId: 'one' } });
  const rootId = chat.snapshot().current.id;
  one.emit('turn.completed', { status: 'completed' }, { threadId: rootId });
  chat.remove(rootId);
  assert.equal(one.calls.removeMcpServer.length, 1);
  assert.equal(two.calls.removeMcpServer.length, 0);
});
