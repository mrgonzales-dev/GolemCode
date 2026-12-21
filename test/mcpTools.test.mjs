import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Chat } from '../src/engine/chat/index.mjs';
import { McpService } from '../src/engine/mcp/index.mjs';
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
    ['regenerate_summary'],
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
