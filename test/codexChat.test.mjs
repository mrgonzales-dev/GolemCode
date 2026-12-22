import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Chat } from '../src/engine/chat/index.mjs';
import { withRuntimeInstructions } from '../src/engine/chat/runtimeInstructions.mjs';
import { activeProviderThread } from '../src/engine/chat/providerThreads.mjs';
import { ProviderRegistry } from '../src/engine/providers/registry.mjs';
import { CodexProvider } from '../src/engine/providers/codex/index.mjs';
import { OpenCodeProvider } from '../src/engine/providers/opencode/provider.mjs';
import { Store } from '../src/engine/storage/index.mjs';

const fixturePath = fileURLToPath(new URL('./fixtures/fake-codex-app-server.mjs', import.meta.url));

const opencodeModel = {
  id: 'oc-model',
  providerID: 'anthropic',
  providerName: 'Anthropic',
  name: 'OC Model',
  variants: ['high'],
  images: true,
};
const codexRawModel = {
  model: 'gpt-6-luna',
  displayName: 'GPT-6 Luna',
  supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
  inputModalities: ['text', 'image'],
  defaultReasoningEffort: 'low',
  isDefault: true,
  hidden: false,
};
const opencodeSelection = { instanceId: 'opencode', providerID: 'anthropic', id: 'oc-model', variant: 'high' };
const codexSelection = { instanceId: 'codex', providerID: 'codex', id: 'gpt-6-luna', variant: 'high' };
const codexModel = { instanceId: 'codex', providerID: 'codex', id: 'gpt-6-luna', variant: 'high' };

async function waitFor(predicate, message = 'condition', timeout = 4000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (await predicate()) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${message}${lastError ? `: ${lastError.message}` : ''}`);
}

function makeOpenCodeClient() {
  const calls = {
    create: [],
    select: [],
    setPermissions: [],
    prompt: [],
    stop: [],
    generateText: [],
    removeMcpServer: [],
  };
  let onRaw;
  let onLost;
  return {
    calls,
    async catalog() {
      return { version: '2.6.4', models: [opencodeModel] };
    },
    async connectEvents(onEvent, lost) {
      onRaw = onEvent;
      onLost = lost;
      return { close() {} };
    },
    async create(...args) {
      calls.create.push(args);
      return 'oc-session-1';
    },
    async active() {
      return false;
    },
    async select(...args) {
      calls.select.push(args);
    },
    async setPermissions(...args) {
      calls.setPermissions.push(args);
    },
    async prompt(...args) {
      calls.prompt.push(args);
      return { data: { id: 'msg_oc_1' } };
    },
    async steer() {},
    async cancelInbox() {},
    async compact() {},
    async stop(...args) {
      calls.stop.push(args);
    },
    async generateText(...args) {
      calls.generateText.push(args);
      return '{"summary":"OpenCode summary","title":"OpenCode title"}';
    },
    async ensureMcpServer() {},
    async removeMcpServer(...args) {
      calls.removeMcpServer.push(args);
    },
    async fork() {
      return 'oc-fork';
    },
    async remove() {},
    async session() {
      return null;
    },
    async reply() {},
    configureBackgroundCompaction() {},
    close() {},
    emit(event) {
      onRaw?.(event);
    },
    lose(error) {
      onLost?.(error);
    },
  };
}

async function setupChat(t, configOverrides = {}, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'golem-codex-chat-'));
  const path = join(dir, 'chats.db');
  const configPath = join(dir, 'codex-config.json');
  const logPath = join(dir, 'codex-log.ndjson');
  const writeConfig = (config) => writeFile(configPath, JSON.stringify({ modelPages: [[codexRawModel]], ...config }));
  await writeConfig(configOverrides);
  const opencodeClient = makeOpenCodeClient();
  const opencode = new OpenCodeProvider({ client: opencodeClient });
  const codex = new CodexProvider({
    binary: process.execPath,
    args: [fixturePath],
    env: { ...process.env, FAKE_CODEX_CONFIG: configPath, FAKE_CODEX_LOG: logPath },
  });
  const registry = new ProviderRegistry([opencode, codex]);
  if (options.seed) await options.seed(path, dir);
  const chat = new Chat(registry, path, dir);
  t.after(async () => {
    chat.close();
    registry.close();
    await rm(dir, { recursive: true, force: true });
  });
  await chat.init();
  await chat.refresh();
  if (options.autoSummary !== true) chat.maybeAutoSummarize = () => {};
  const readLog = async () => {
    try {
      const text = await readFile(logPath, 'utf8');
      return text
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    } catch {
      return [];
    }
  };
  return { dir, path, configPath, logPath, writeConfig, opencodeClient, opencode, codex, registry, chat, readLog };
}

test('sends a root chat turn through Codex and renders streamed text/tool diff items', async (t) => {
  const { dir, chat, readLog } = await setupChat(t, {
    responses: {
      'thread/start': { thread: { id: 'codex-thread-1' } },
      'turn/start': { turn: { id: 'turn-1' } },
    },
    afterRequest: {
      'turn/start': [
        { method: 'turn/started', params: { threadId: 'codex-thread-1', turn: { id: 'turn-1' }, emittedAtMs: 1000 } },
        {
          method: 'item/agentMessage/delta',
          params: { threadId: 'codex-thread-1', turnId: 'turn-1', itemId: 'msg-1', delta: 'Hel', emittedAtMs: 1100 },
        },
        {
          method: 'item/agentMessage/delta',
          params: { threadId: 'codex-thread-1', turnId: 'turn-1', itemId: 'msg-1', delta: 'lo', emittedAtMs: 1110 },
        },
        {
          method: 'item/completed',
          params: {
            threadId: 'codex-thread-1',
            turnId: 'turn-1',
            item: { type: 'agentMessage', id: 'msg-1', text: 'Hello', phase: 'final_answer' },
            completedAtMs: 1200,
          },
        },
        {
          method: 'item/started',
          params: {
            threadId: 'codex-thread-1',
            turnId: 'turn-1',
            item: {
              type: 'fileChange',
              id: 'fc-1',
              status: 'inProgress',
              changes: [{ path: 'src/a.js', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new' }],
            },
            startedAtMs: 1250,
          },
        },
        {
          method: 'item/completed',
          params: {
            threadId: 'codex-thread-1',
            turnId: 'turn-1',
            item: {
              type: 'fileChange',
              id: 'fc-1',
              status: 'completed',
              changes: [{ path: 'src/a.js', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new' }],
            },
            completedAtMs: 1300,
          },
        },
        {
          method: 'turn/completed',
          params: { threadId: 'codex-thread-1', turn: { id: 'turn-1', status: 'completed' }, emittedAtMs: 1400 },
        },
      ],
    },
  });

  await chat.send({ text: 'Create a file', model: codexModel });
  await waitFor(() => chat.current.turns[0]?.status === 'completed', 'Codex turn completion');

  const turn = chat.snapshot().current.turns[0];
  assert.equal(turn.status, 'completed');
  assert.equal(turn.model, 'GPT-6 Luna');
  assert.equal(typeof turn.providerThreadId, 'string');
  const text = turn.items.find((item) => item.kind === 'text');
  assert.equal(text.text, 'Hello');
  const tool = turn.items.find((item) => item.kind === 'tool');
  assert.equal(tool.name, 'write');
  assert.equal(tool.status, 'completed');
  assert.deepEqual(tool.input, { filePath: 'src/a.js' });
  assert.deepEqual(tool.fileChanges, [{ path: 'src/a.js', status: 'modified', patch: '@@ -1 +1 @@\n-old\n+new' }]);
  assert.equal(chat.current.session, 'codex-thread-1');
  const active = activeProviderThread(chat.current);
  assert.equal(active.instanceId, 'codex');
  assert.equal(active.nativeThreadId, 'codex-thread-1');

  const log = await readLog();
  const threadStart = log.find((entry) => entry.method === 'thread/start');
  assert.equal(threadStart.params.cwd, dir);
  assert.equal(threadStart.params.model, 'gpt-6-luna');
  const turnStart = log.find((entry) => entry.method === 'turn/start');
  assert.equal(turnStart.params.threadId, 'codex-thread-1');
  assert.equal(turnStart.params.model, 'gpt-6-luna');
  assert.equal(turnStart.params.effort, 'high');
  assert.deepEqual(turnStart.params.input, [{ type: 'text', text: withRuntimeInstructions('Create a file') }]);
});

test('Codex approval request renders a permission item and reply sends native decision', async (t) => {
  const { chat, readLog } = await setupChat(t, {
    responses: {
      'thread/start': { thread: { id: 'codex-thread-1' } },
      'turn/start': { turn: { id: 'turn-1' } },
    },
    afterRequest: {
      'turn/start': [
        {
          serverRequest: {
            id: 900,
            method: 'item/commandExecution/requestApproval',
            params: {
              threadId: 'codex-thread-1',
              turnId: 'turn-1',
              itemId: 'exec-1',
              approvalId: null,
              command: 'rm -rf build',
              cwd: '/work',
              reason: 'cleanup',
              startedAtMs: 123,
            },
          },
          waitForResponse: true,
        },
        {
          method: 'turn/completed',
          params: { threadId: 'codex-thread-1', turn: { id: 'turn-1', status: 'completed' }, emittedAtMs: 1500 },
        },
      ],
    },
  });
  await chat.setPermission('supervised');
  await chat.send({ text: 'Delete build', model: codexModel });
  await waitFor(
    () => chat.current.turns[0]?.items.some((item) => item.kind === 'permission' && item.status === 'pending'),
    'Codex permission request',
  );
  const permission = chat.current.turns[0].items.find((item) => item.kind === 'permission');
  assert.equal(permission.name, 'Run command');
  assert.deepEqual(permission.resources, ['rm -rf build', '/work', 'cleanup']);
  assert.deepEqual(permission.save, ['command']);

  await chat.reply({ id: permission.id, decision: 'always' });
  await waitFor(() => chat.current.turns[0]?.status === 'completed', 'Codex turn completion after reply');
  const resolved = chat.snapshot().current.turns[0].items.find((item) => item.id === permission.id);
  assert.equal(resolved.status, 'completed');
  const log = await readLog();
  const response = log.find((entry) => entry.id === 900 && 'result' in entry);
  assert.deepEqual(response.result, { decision: 'acceptForSession' });
});

test('answers Codex user-input question through the existing question UI model', async (t) => {
  const questions = [
    {
      id: 'choice',
      header: 'Pick one',
      question: 'Which option?',
      isOther: true,
      isSecret: false,
      options: [
        { label: 'A', description: 'Option A' },
        { label: 'C', description: 'Option C' },
      ],
    },
  ];
  const { chat, readLog } = await setupChat(t, {
    responses: {
      'thread/start': { thread: { id: 'codex-thread-1' } },
      'turn/start': { turn: { id: 'turn-1' } },
    },
    afterRequest: {
      'turn/start': [
        {
          serverRequest: {
            id: 910,
            method: 'item/tool/requestUserInput',
            params: { threadId: 'codex-thread-1', turnId: 'turn-1', itemId: 'call_1', questions },
          },
          waitForResponse: true,
        },
        {
          method: 'turn/completed',
          params: { threadId: 'codex-thread-1', turn: { id: 'turn-1', status: 'completed' }, emittedAtMs: 1600 },
        },
      ],
    },
  });
  await chat.send({ text: 'Ask me', model: codexModel });
  await waitFor(
    () => chat.current.turns[0]?.items.some((item) => item.kind === 'form' && item.status === 'pending'),
    'Codex question request',
  );
  const question = chat.current.turns[0].items.find((item) => item.kind === 'form');
  assert.equal(question.id, 'codex-request:910');
  assert.equal(question.name, 'Input requested');
  assert.deepEqual(question.questions, [
    {
      id: 'choice',
      header: 'Pick one',
      question: 'Which option?',
      options: [
        { label: 'A', value: 'A', description: 'Option A' },
        { label: 'C', value: 'C', description: 'Option C' },
      ],
      multiSelect: false,
      allowCustomAnswer: true,
      required: true,
    },
  ]);

  await chat.reply({ id: question.id, answer: { choice: 'A' } });
  await waitFor(() => chat.current.turns[0]?.status === 'completed', 'Codex turn completion after answer');
  const resolved = chat.snapshot().current.turns[0].items.find((item) => item.id === question.id);
  assert.equal(resolved.status, 'completed');
  assert.deepEqual(resolved.answer, { choice: 'A' });
  const log = await readLog();
  const response = log.find((entry) => entry.id === 910 && 'result' in entry);
  assert.deepEqual(response.result, { answers: { choice: { answers: ['A'] } } });
});

test('provider switch from OpenCode to Codex injects handoff and preserves visible history', async (t) => {
  const { opencodeClient, chat, readLog } = await setupChat(t, {
    responses: {
      'thread/start': { thread: { id: 'codex-thread-1' } },
      'turn/start': { turn: { id: 'turn-2' } },
    },
    afterRequest: {
      'turn/start': [
        {
          method: 'item/completed',
          params: {
            threadId: 'codex-thread-1',
            turnId: 'turn-2',
            item: { type: 'agentMessage', id: 'msg-2', text: 'second answer', phase: 'final_answer' },
            completedAtMs: 1100,
          },
        },
        {
          method: 'turn/completed',
          params: { threadId: 'codex-thread-1', turn: { id: 'turn-2', status: 'completed' }, emittedAtMs: 1200 },
        },
      ],
    },
  });

  await chat.send({ text: 'first request', model: opencodeSelection });
  opencodeClient.emit({
    type: 'session.text.delta',
    data: { sessionID: 'oc-session-1', assistantMessageID: 'a1', ordinal: 0, delta: 'first ' },
  });
  opencodeClient.emit({
    type: 'session.text.ended',
    data: { sessionID: 'oc-session-1', assistantMessageID: 'a1', ordinal: 0, text: 'first answer' },
  });
  opencodeClient.emit({ type: 'session.execution.succeeded', data: { sessionID: 'oc-session-1' } });
  await waitFor(() => chat.current.turns[0]?.status === 'completed', 'OpenCode turn completion');
  const firstThreadId = chat.current.turns[0].providerThreadId;
  assert.equal(chat.current.turns[0].items.find((item) => item.kind === 'text').text, 'first answer');

  chat.pick(codexSelection);
  await chat.send({ text: 'second request', model: codexModel });
  await waitFor(() => chat.current.turns[1]?.status === 'completed', 'Codex turn completion after switch');

  const log = await readLog();
  const turnStart = log.find((entry) => entry.method === 'turn/start');
  const inputText = turnStart.params.input.find((entry) => entry.type === 'text').text;
  assert.ok(inputText.startsWith(withRuntimeInstructions('Continue this conversation in a new provider session.')));
  assert.match(inputText, /first request/);
  assert.match(inputText, /first answer/);
  assert.match(inputText, /second request/);
  assert.equal(opencodeClient.calls.create.length, 1);
  assert.equal(opencodeClient.calls.prompt.length, 1);
  const current = chat.snapshot().current;
  assert.equal(current.turns.length, 2);
  assert.equal(current.turns[0].items.find((item) => item.kind === 'text').text, 'first answer');
  assert.equal(current.turns[1].items.find((item) => item.kind === 'text').text, 'second answer');
  assert.equal(current.providerThreads.length, 2);
  assert.equal(current.providerThreads[0].instanceId, 'opencode');
  assert.equal(current.providerThreads[0].nativeThreadId, 'oc-session-1');
  assert.equal(current.providerThreads[1].instanceId, 'codex');
  assert.equal(current.providerThreads[1].nativeThreadId, 'codex-thread-1');
  assert.notEqual(current.turns[1].providerThreadId, firstThreadId);
  assert.equal(current.turns[1].providerThreadId, current.providerThreads[1].id);
  assert.equal(current.session, 'codex-thread-1');
  assert.equal(activeProviderThread(chat.current).instanceId, 'codex');
});

test('Codex summary update calls generateText on an ephemeral Codex thread', async (t) => {
  const summaryText = JSON.stringify({ summary: 'Fixing the login retry queue.', title: 'Login retry fix' });
  const { dir, chat, readLog } = await setupChat(
    t,
    {
      responses: {
        'thread/start': { thread: { id: 'ephemeral-summary' } },
        'turn/start': { turn: { id: 'summary-turn' } },
      },
      afterRequest: {
        'turn/start': [
          {
            method: 'item/completed',
            params: {
              threadId: 'ephemeral-summary',
              turnId: 'summary-turn',
              item: { type: 'agentMessage', id: 'sum-msg', text: summaryText, phase: 'final_answer' },
              completedAtMs: 10,
            },
          },
          {
            method: 'turn/completed',
            params: {
              threadId: 'ephemeral-summary',
              turn: { id: 'summary-turn', status: 'completed' },
              emittedAtMs: 20,
            },
          },
        ],
      },
    },
    {
      seed: async (path, workspace) => {
        const store = new Store(path);
        const project = { id: crypto.randomUUID(), title: 'Work', workspaceRoot: workspace, created: 1, updated: 1 };
        store.saveProject(project);
        store.saveChat({
          id: 'root',
          projectId: project.id,
          directory: workspace,
          title: 'Old title',
          titleSource: 'initial',
          updated: 10,
          created: 10,
          selection: codexSelection,
          permission: 'full-access',
        });
        store.saveTurn(
          'root',
          {
            id: 'seed-turn-1',
            text: 'Fix the login retry queue',
            attachments: [],
            status: 'completed',
            model: 'GPT-6 Luna',
            created: 1,
            finished: 2,
            items: [{ id: 'seed-text-1', kind: 'text', text: 'The login retry queue is fixed.' }],
          },
          0,
        );
        store.setCurrent('root');
        store.setCurrentProject(project.id);
        store.close();
      },
    },
  );

  const result = await chat.updateThreadSummary('root');
  assert.deepEqual(
    { status: result.status, title: result.title, summary: result.summary },
    { status: 'updated', title: 'Login retry fix', summary: 'Fixing the login retry queue.' },
  );
  const record = chat.records.find((entry) => entry.id === 'root');
  assert.equal(record.title, 'Login retry fix');
  assert.equal(record.summary, 'Fixing the login retry queue.');
  assert.equal(record.titleSource, 'generated');
  assert.match(dir, /golem-codex-chat-/);

  const log = await readLog();
  const threadStart = log.find((entry) => entry.method === 'thread/start');
  assert.equal(threadStart.params.cwd, dir);
  assert.equal(threadStart.params.model, 'gpt-6-luna');
  assert.equal(threadStart.params.ephemeral, true);
  assert.equal(threadStart.params.approvalPolicy, 'never');
  assert.equal(threadStart.params.sandbox, 'read-only');
  const turnStart = log.find((entry) => entry.method === 'turn/start');
  assert.equal(turnStart.params.threadId, 'ephemeral-summary');
  assert.match(turnStart.params.input[0].text, /Write the summary first/);
});

test('Codex process exit fails the active turn and the next send resumes via thread/resume', async (t) => {
  const { writeConfig, chat, readLog } = await setupChat(t, {
    responses: {
      'thread/start': { thread: { id: 'codex-thread-1' } },
      'turn/start': { turn: { id: 'turn-1' } },
    },
    afterRequest: {
      'turn/start': [
        {
          method: 'item/started',
          params: {
            threadId: 'codex-thread-1',
            turnId: 'turn-1',
            item: { type: 'commandExecution', id: 'exec-1', command: 'sleep 100', status: 'inProgress' },
            startedAtMs: 999,
          },
        },
        { method: 'turn/started', params: { threadId: 'codex-thread-1', turn: { id: 'turn-1' }, emittedAtMs: 1000 } },
        { delayMs: 40, exit: true },
      ],
    },
  });

  await chat.send({ text: 'work', model: codexModel });
  await waitFor(() => chat.current.turns[0]?.status === 'failed', 'Codex exit failure');
  const failed = chat.snapshot().current.turns[0];
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /Codex exited with code 0\./);
  for (const item of failed.items) {
    assert.notEqual(item.status, 'pending');
    assert.notEqual(item.status, 'running');
  }
  assert.equal(failed.items.find((item) => item.kind === 'tool')?.status, 'stopped');
  assert.equal(chat.current.session, 'codex-thread-1');

  await writeConfig({
    responses: {
      'thread/start': { thread: { id: 'codex-thread-1' } },
      'thread/resume': { thread: { id: 'codex-thread-1' } },
      'turn/start': { turn: { id: 'turn-2' } },
    },
    afterRequest: {
      'turn/start': [
        {
          method: 'item/completed',
          params: {
            threadId: 'codex-thread-1',
            turnId: 'turn-2',
            item: { type: 'agentMessage', id: 'msg-2', text: 'resumed', phase: 'final_answer' },
            completedAtMs: 1100,
          },
        },
        {
          method: 'turn/completed',
          params: { threadId: 'codex-thread-1', turn: { id: 'turn-2', status: 'completed' }, emittedAtMs: 1200 },
        },
      ],
    },
  });
  await chat.send({ text: 'again', model: codexModel });
  await waitFor(
    () => chat.current.turns.length === 2 && chat.current.turns[1]?.status === 'completed',
    'resumed Codex turn completion',
  );
  const resumed = chat.snapshot().current.turns[1];
  assert.equal(resumed.items.find((item) => item.kind === 'text').text, 'resumed');
  assert.equal(chat.current.providerThreads.length, 1);
  assert.equal(activeProviderThread(chat.current).nativeThreadId, 'codex-thread-1');

  const log = await readLog();
  assert.equal(log.filter((entry) => entry.method === 'initialize').length, 2);
  const resumes = log.filter((entry) => entry.method === 'thread/resume');
  assert.equal(resumes.length, 1);
  assert.deepEqual(resumes[0].params, {
    threadId: 'codex-thread-1',
    excludeTurns: true,
    model: 'gpt-6-luna',
    approvalPolicy: 'never',
    approvalsReviewer: 'user',
    sandbox: 'danger-full-access',
  });
  assert.ok(
    log.findIndex((entry) => entry.method === 'thread/resume') <
      log.findLastIndex((entry) => entry.method === 'turn/start' && entry.params.threadId === 'codex-thread-1'),
  );
});
