import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Chat } from '../src/engine/chat/index.mjs';
import { McpService } from '../src/engine/mcp/index.mjs';
import { registerMcpTools } from '../src/engine/mcp/tools.mjs';

const tokenOf = (config) => config.authorizationHeader.replace(/^Bearer\s+/, '');
async function rpc(service, token, message) {
  const response = await fetch(service.endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify(message),
  });
  return { status: response.status, body: await response.json() };
}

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
    ['regenerate_title'],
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
