import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CodexProvider,
  codexCapabilities,
  codexModelCatalog,
  codexPermissionPolicy,
  codexTurnInput,
  resolveCodexBinary,
} from '../src/engine/providers/codex/index.mjs';
import { PROVIDER_ERROR_CODES } from '../src/engine/providers/contracts.mjs';
import { ProviderRegistry } from '../src/engine/providers/registry.mjs';

const fixturePath = fileURLToPath(new URL('./fixtures/fake-codex-app-server.mjs', import.meta.url));

async function makeProvider(t, configOverrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'golem-codex-provider-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const configPath = join(dir, 'config.json');
  const logPath = join(dir, 'log.ndjson');
  const config = {
    modelPages: [
      [
        {
          model: 'gpt-6-luna',
          displayName: 'GPT-6 Luna',
          supportedReasoningEfforts: [
            { reasoningEffort: 'low' },
            { reasoningEffort: 'high' },
            { reasoningEffort: 'low' },
          ],
          inputModalities: ['text', 'image'],
          defaultReasoningEffort: 'low',
          isDefault: false,
          hidden: false,
        },
      ],
      [
        {
          model: 'gpt-6-astra',
          displayName: 'GPT-6 Astra',
          supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'high' }],
          inputModalities: ['text'],
          defaultReasoningEffort: 'medium',
          isDefault: true,
          hidden: false,
        },
        { model: 'gpt-hidden', hidden: true },
      ],
    ],
    ...configOverrides,
  };
  await writeFile(configPath, JSON.stringify(config));
  const provider = new CodexProvider({
    binary: process.execPath,
    args: [fixturePath],
    env: { ...process.env, FAKE_CODEX_CONFIG: configPath, FAKE_CODEX_LOG: logPath },
  });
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
  t.after(() => provider.close());
  return { provider, readLog };
}

test('resolveCodexBinary prefers explicit/env then known home paths', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-codex-bin-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const localBin = join(dir, '.local', 'bin');
  await mkdir(localBin, { recursive: true });
  await writeFile(join(localBin, process.platform === 'win32' ? 'codex.exe' : 'codex'), '');
  assert.equal(resolveCodexBinary({ binary: '/custom/codex', env: {}, home: dir }), '/custom/codex');
  assert.equal(resolveCodexBinary({ env: { GOLEMCODE_CODEX_BIN: '/env/codex' }, home: dir }), '/env/codex');
  assert.equal(
    resolveCodexBinary({ env: {}, home: dir }),
    join(localBin, process.platform === 'win32' ? 'codex.exe' : 'codex'),
  );
  assert.equal(
    resolveCodexBinary({ env: {}, home: join(dir, 'missing-home') }),
    process.platform === 'win32' ? 'codex.exe' : 'codex',
  );
});

test('codexModelCatalog maps variants, images, default, instance; hides hidden models', () => {
  const models = codexModelCatalog([
    {
      model: 'gpt-b',
      displayName: 'Beta',
      hidden: false,
      supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }, { reasoningEffort: 'low' }],
      inputModalities: ['text', 'image'],
      isDefault: false,
    },
    { id: 'gpt-a', displayName: 'Alpha', hidden: false, supportedReasoningEfforts: [], inputModalities: ['text'] },
    { model: 'hidden', hidden: true },
    { model: 'gpt-z', displayName: 'Zed', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'medium' }] },
  ]);
  assert.deepEqual(
    models.map((model) => model.id),
    ['gpt-z', 'gpt-a', 'gpt-b'],
  );
  assert.deepEqual(models[0], {
    id: 'gpt-z',
    instanceId: 'codex',
    driver: 'codex',
    providerID: 'codex',
    providerName: 'Codex',
    name: 'Zed',
    variants: ['medium'],
    images: false,
    isDefault: true,
  });
  assert.equal(models[1].isDefault, undefined);
  assert.deepEqual(models[2].variants, ['low', 'high']);
  assert.equal(models[2].images, true);
});

test('codexPermissionPolicy maps the three modes to sandbox and approval policies', () => {
  assert.deepEqual(codexPermissionPolicy('supervised'), {
    approvalPolicy: 'untrusted',
    approvalsReviewer: 'user',
    sandbox: 'read-only',
    sandboxPolicy: { type: 'readOnly', networkAccess: false },
  });
  assert.deepEqual(codexPermissionPolicy('auto-accept-edits'), {
    approvalPolicy: 'on-request',
    approvalsReviewer: 'user',
    sandbox: 'workspace-write',
    sandboxPolicy: {
      type: 'workspaceWrite',
      writableRoots: [],
      networkAccess: false,
      excludeTmpdirEnvVar: false,
      excludeSlashTmp: false,
    },
  });
  assert.deepEqual(codexPermissionPolicy('full-access'), {
    approvalPolicy: 'never',
    approvalsReviewer: 'user',
    sandbox: 'danger-full-access',
    sandboxPolicy: { type: 'dangerFullAccess' },
  });
  assert.deepEqual(codexPermissionPolicy('bogus'), codexPermissionPolicy('full-access'));
  assert.deepEqual(codexPermissionPolicy(), codexPermissionPolicy('full-access'));
});

test('codexCapabilities and codexTurnInput follow the neutral contract', () => {
  const capabilities = codexCapabilities();
  assert.equal(capabilities.steering, true);
  assert.equal(capabilities.cancelSteer, false);
  assert.equal(capabilities.backgroundCompaction, false);
  assert.equal(capabilities.forkBeforeTurn, false);
  assert.equal(capabilities.mcp, true);
  assert.equal(capabilities.textGeneration, true);
  assert.deepEqual(codexTurnInput('hello', [{ uri: 'data:image/png;base64,abc' }, { uri: 'file:///tmp/a.png' }]), [
    { type: 'text', text: 'hello' },
    { type: 'image', url: 'data:image/png;base64,abc' },
  ]);
  assert.deepEqual(codexTurnInput('', []), [{ type: 'text', text: '' }]);
});

test('catalog paginates model/list and exposes no account identity', async (t) => {
  const { provider, readLog } = await makeProvider(t, {
    account: { type: 'chatgpt', email: 'secret@example.com', planType: 'plus', userId: 'secret-id' },
  });
  const snapshot = await provider.catalog({ directory: '/work' });
  assert.equal(snapshot.instanceId, 'codex');
  assert.equal(snapshot.driver, 'codex');
  assert.equal(snapshot.displayName, 'Codex');
  assert.equal(snapshot.version, '0.179.0');
  assert.equal(snapshot.status, 'ready');
  assert.deepEqual(
    snapshot.models.map((model) => [model.id, model.instanceId, model.isDefault]),
    [
      ['gpt-6-astra', 'codex', true],
      ['gpt-6-luna', 'codex', undefined],
    ],
  );
  assert.equal(snapshot.models[0].variants.join(','), 'medium,high');
  assert.equal(snapshot.capabilities.cancelSteer, false);
  assert.equal(snapshot.capabilities.backgroundCompaction, false);
  assert.equal(snapshot.capabilities.forkBeforeTurn, false);
  assert.equal(snapshot.capabilities.mcp, true);
  const serialized = JSON.stringify(snapshot);
  assert.equal(serialized.includes('secret@example.com'), false);
  assert.equal(serialized.includes('secret-id'), false);
  assert.equal(serialized.includes('planType'), false);
  const log = await readLog();
  const modelRequests = log.filter((entry) => entry.method === 'model/list');
  assert.equal(modelRequests.length, 2);
  assert.deepEqual(modelRequests[0].params, { includeHidden: false });
  assert.deepEqual(modelRequests[1].params, { includeHidden: false, cursor: '1' });
  assert.deepEqual(log.find((entry) => entry.method === 'account/read').params, { refreshToken: false });
});

test('signed-out catalog rejects with auth_required and does not leak raw account response', async (t) => {
  const { provider } = await makeProvider(t, { account: 'none' });
  await assert.rejects(
    provider.catalog({ directory: '/work' }),
    (error) => error.code === PROVIDER_ERROR_CODES.AUTH_REQUIRED && /codex login/i.test(error.message),
  );
  await assert.rejects(provider.catalog({ directory: '/work' }), (error) => {
    assert.equal(error.message.includes('planType'), false);
    assert.equal(error.message.includes('requiresOpenaiAuth'), false);
    return true;
  });
});

const waitFor = async (predicate, timeout = 2000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('Timed out waiting for condition.');
};

test('openThread starts a thread with mapped permissions and startTurn emits text and reasoning events', async (t) => {
  const { provider, readLog } = await makeProvider(t, {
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
            item: { type: 'agentMessage', id: 'msg-1', text: 'Hello' },
            completedAtMs: 1200,
          },
        },
        {
          method: 'item/completed',
          params: {
            threadId: 'codex-thread-1',
            turnId: 'turn-1',
            item: { type: 'reasoning', id: 'rs-1', summary: ['thinking'], content: ['detail'] },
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
  const events = [];
  const stream = await provider.connectEvents({ onEvent: (event) => events.push(event), onLost: () => {} });
  t.after(() => stream.close());
  const selection = { instanceId: 'codex', driver: 'codex', providerID: 'codex', id: 'gpt-6-luna', variant: 'high' };
  const opened = await provider.openThread({
    threadId: 'chat-1',
    nativeThreadId: null,
    directory: '/work',
    selection,
    permission: 'auto-accept-edits',
  });
  assert.deepEqual(opened, { nativeThreadId: 'codex-thread-1' });
  const admitted = await provider.startTurn({
    threadId: 'chat-1',
    nativeThreadId: 'codex-thread-1',
    directory: '/work',
    selection,
    permission: 'auto-accept-edits',
    message: { id: 'u1', text: 'hello', files: [{ uri: 'data:image/png;base64,abc' }] },
  });
  assert.deepEqual(admitted, { messageId: 'turn-1' });
  await waitFor(() => events.some((event) => event.type === 'turn.completed'));
  const log = await readLog();
  assert.deepEqual(log.find((entry) => entry.method === 'thread/start').params, {
    cwd: '/work',
    model: 'gpt-6-luna',
    approvalPolicy: 'on-request',
    approvalsReviewer: 'user',
    sandbox: 'workspace-write',
  });
  assert.deepEqual(log.find((entry) => entry.method === 'turn/start').params, {
    threadId: 'codex-thread-1',
    input: [
      { type: 'text', text: 'hello' },
      { type: 'image', url: 'data:image/png;base64,abc' },
    ],
    model: 'gpt-6-luna',
    effort: 'high',
    approvalPolicy: 'on-request',
    approvalsReviewer: 'user',
    sandboxPolicy: {
      type: 'workspaceWrite',
      writableRoots: [],
      networkAccess: false,
      excludeTmpdirEnvVar: false,
      excludeSlashTmp: false,
    },
    summary: 'auto',
  });
  assert.ok(events.every((event) => event.threadId === 'chat-1'));
  assert.ok(events.every((event) => typeof event.id === 'string' && event.id.length > 0));
  assert.equal(new Set(events.map((event) => event.id)).size, events.length);
  assert.deepEqual(
    events.map((event) => [event.type, event.created]),
    [
      ['text.delta', 1100],
      ['text.delta', 1110],
      ['text.completed', 1200],
      ['reasoning.completed', 1300],
      ['turn.completed', undefined],
    ],
  );
  const deltas = events.filter((event) => event.type === 'text.delta');
  assert.deepEqual(
    deltas.map((event) => [event.textId, event.delta]),
    [
      ['msg-1', 'Hel'],
      ['msg-1', 'lo'],
    ],
  );
  assert.equal(events.find((event) => event.type === 'text.completed').text, 'Hello');
  assert.equal(events.find((event) => event.type === 'reasoning.completed').text, 'thinking\ndetail');
  assert.equal(events.at(-1).status, 'completed');
});

test('startTurn resumes unloaded persisted threads and maps missing threads to provider.not_found', async (t) => {
  const { provider, readLog } = await makeProvider(t, {
    responses: {
      'thread/resume': { thread: { id: 'persisted-1' } },
      'turn/start': { turn: { id: 'turn-2' } },
    },
  });
  const selection = { instanceId: 'codex', providerID: 'codex', id: 'gpt-6-luna' };
  const admitted = await provider.startTurn({
    threadId: 'chat-p',
    nativeThreadId: 'persisted-1',
    directory: '/work',
    selection,
    permission: 'full-access',
    message: { id: 'u1', text: 'continue', files: [] },
  });
  assert.deepEqual(admitted, { messageId: 'turn-2' });
  const log = await readLog();
  assert.deepEqual(log.find((entry) => entry.method === 'thread/resume').params, {
    threadId: 'persisted-1',
    excludeTurns: true,
    model: 'gpt-6-luna',
    approvalPolicy: 'never',
    approvalsReviewer: 'user',
    sandbox: 'danger-full-access',
  });
  assert.equal(
    log.findIndex((entry) => entry.method === 'thread/resume') <
      log.findIndex((entry) => entry.method === 'turn/start'),
    true,
  );
  provider.close();

  const { provider: missing } = await makeProvider(t, {
    responses: { 'thread/resume': { error: { code: -32000, message: 'no rollout found for thread' } } },
  });
  await assert.rejects(
    missing.startTurn({
      threadId: 'chat-missing',
      nativeThreadId: 'gone-1',
      directory: '/work',
      selection,
      permission: 'full-access',
      message: { id: 'u1', text: 'hello', files: [] },
    }),
    (error) => error.code === PROVIDER_ERROR_CODES.NOT_FOUND,
  );
});

test('stop interrupts active turn and isThreadActive tracks turn lifecycle', async (t) => {
  const { provider, readLog } = await makeProvider(t, {
    responses: {
      'thread/start': { thread: { id: 'codex-thread-1' } },
      'turn/start': { turn: { id: 'turn-1' } },
      'turn/interrupt': {},
    },
    afterRequest: {
      'turn/start': [
        { method: 'turn/started', params: { threadId: 'codex-thread-1', turn: { id: 'turn-1' }, emittedAtMs: 1000 } },
      ],
      'turn/interrupt': [
        {
          method: 'turn/completed',
          params: { threadId: 'codex-thread-1', turn: { id: 'turn-1', status: 'interrupted' }, emittedAtMs: 1200 },
        },
      ],
    },
  });
  const events = [];
  const stream = await provider.connectEvents({ onEvent: (event) => events.push(event), onLost: () => {} });
  t.after(() => stream.close());
  const selection = { instanceId: 'codex', providerID: 'codex', id: 'gpt-6-luna' };
  await provider.openThread({
    threadId: 'chat-1',
    nativeThreadId: null,
    directory: '/work',
    selection,
    permission: 'full-access',
  });
  await provider.startTurn({
    threadId: 'chat-1',
    nativeThreadId: 'codex-thread-1',
    directory: '/work',
    selection,
    permission: 'full-access',
    message: { id: 'u1', text: 'work', files: [] },
  });
  assert.equal(await provider.isThreadActive({ nativeThreadId: 'codex-thread-1' }), true);
  await provider.stop({ threadId: 'chat-1', nativeThreadId: 'codex-thread-1' });
  await waitFor(() => events.some((event) => event.type === 'turn.completed'));
  assert.deepEqual(events.find((event) => event.type === 'turn.completed').status, 'stopped');
  assert.equal(await provider.isThreadActive({ nativeThreadId: 'codex-thread-1' }), false);
  const log = await readLog();
  assert.deepEqual(log.find((entry) => entry.method === 'turn/interrupt').params, {
    threadId: 'codex-thread-1',
    turnId: 'turn-1',
  });
  const before = log.filter((entry) => entry.method === 'turn/interrupt').length;
  await provider.stop({ threadId: 'chat-1', nativeThreadId: 'codex-thread-1' });
  const after = (await readLog()).filter((entry) => entry.method === 'turn/interrupt').length;
  assert.equal(after, before);
});

test('process exit fails active turn, calls onLost, and next start reopens', async (t) => {
  const { provider, readLog } = await makeProvider(t, {
    responses: {
      'thread/start': { thread: { id: 'codex-thread-1' } },
      'turn/start': { turn: { id: 'turn-1' } },
    },
    afterRequest: {
      'turn/start': [
        { method: 'turn/started', params: { threadId: 'codex-thread-1', turn: { id: 'turn-1' }, emittedAtMs: 1000 } },
      ],
    },
    exitAfterRequest: 'model/list',
  });
  const events = [];
  const lost = [];
  const stream = await provider.connectEvents({
    onEvent: (event) => events.push(event),
    onLost: (error) => lost.push(error),
  });
  t.after(() => stream.close());
  const selection = { instanceId: 'codex', providerID: 'codex', id: 'gpt-6-luna' };
  await provider.openThread({
    threadId: 'chat-1',
    nativeThreadId: null,
    directory: '/work',
    selection,
    permission: 'full-access',
  });
  await provider.startTurn({
    threadId: 'chat-1',
    nativeThreadId: 'codex-thread-1',
    directory: '/work',
    selection,
    permission: 'full-access',
    message: { id: 'u1', text: 'work', files: [] },
  });
  assert.equal(await provider.isThreadActive({ nativeThreadId: 'codex-thread-1' }), true);
  await provider.rpc.request('model/list', { includeHidden: false }).catch(() => {});
  await waitFor(() => lost.length === 1);
  assert.equal(lost[0] instanceof Error, true);
  const terminal = events.find((event) => event.type === 'turn.completed');
  assert.equal(terminal.status, 'failed');
  assert.equal(typeof terminal.error.message, 'string');
  assert.ok(terminal.error.message.length > 0 && terminal.error.message.length <= 500);
  assert.equal(await provider.isThreadActive({ nativeThreadId: 'codex-thread-1' }), false);
  const restarted = await provider.start();
  assert.equal(restarted.version, '0.179.0');
  await waitFor(async () => (await readLog()).filter((entry) => entry.method === 'initialize').length === 2);
});

test('notifications for unknown threads are ignored', async (t) => {
  const { provider } = await makeProvider(t, {
    responses: {
      'thread/start': { thread: { id: 'codex-thread-1' } },
      'model/list': { data: [], nextCursor: null },
    },
    afterRequest: {
      'model/list': [
        {
          method: 'item/agentMessage/delta',
          params: { threadId: 'other-thread', itemId: 'x', delta: 'wrong', emittedAtMs: 1 },
        },
        {
          method: 'item/agentMessage/delta',
          params: { threadId: 'codex-thread-1', itemId: 'msg-1', delta: 'right', emittedAtMs: 2 },
        },
      ],
    },
  });
  const events = [];
  const stream = await provider.connectEvents({ onEvent: (event) => events.push(event), onLost: () => {} });
  t.after(() => stream.close());
  const selection = { instanceId: 'codex', providerID: 'codex', id: 'gpt-6-luna' };
  await provider.openThread({
    threadId: 'chat-1',
    nativeThreadId: null,
    directory: '/work',
    selection,
    permission: 'full-access',
  });
  await provider.rpc.request('model/list', { includeHidden: false });
  await waitFor(() => events.some((event) => event.type === 'text.delta' && event.delta === 'right'));
  assert.equal(
    events.some((event) => event.delta === 'wrong'),
    false,
  );
  assert.deepEqual(
    events.map((event) => [event.type, event.threadId, event.delta]),
    [['text.delta', 'chat-1', 'right']],
  );
});

test('provider start failure resets so a later start retries', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'golem-codex-retry-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const configPath = join(dir, 'config.json');
  const logPath = join(dir, 'log.ndjson');
  await writeFile(configPath, JSON.stringify({}));
  const provider = new CodexProvider({ binary: join(dir, 'missing-codex') });
  t.after(() => provider.close());
  await assert.rejects(provider.start(), /Install Codex CLI/);
  provider.binary = process.execPath;
  provider.args = [fixturePath];
  provider.env = { ...process.env, FAKE_CODEX_CONFIG: configPath, FAKE_CODEX_LOG: logPath };
  const info = await provider.start();
  assert.equal(info.version, '0.179.0');
  assert.equal(info.codexHome, '/tmp/codex');
  provider.close();
});

test('tool notifications emit neutral shell and write events with diff metadata', async (t) => {
  const { provider } = await makeProvider(t, {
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
            item: { type: 'commandExecution', id: 'exec-1', command: 'echo hi', status: 'inProgress' },
            startedAtMs: 1000,
          },
        },
        {
          method: 'item/completed',
          params: {
            threadId: 'codex-thread-1',
            turnId: 'turn-1',
            item: {
              type: 'commandExecution',
              id: 'exec-1',
              status: 'completed',
              aggregatedOutput: 'hi\n',
              exitCode: 0,
            },
            completedAtMs: 1100,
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
            startedAtMs: 1200,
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
  const events = [];
  const stream = await provider.connectEvents({ onEvent: (event) => events.push(event), onLost: () => {} });
  t.after(() => stream.close());
  const selection = { instanceId: 'codex', providerID: 'codex', id: 'gpt-6-luna' };
  await provider.openThread({
    threadId: 'chat-1',
    nativeThreadId: null,
    directory: '/work',
    selection,
    permission: 'full-access',
  });
  await provider.startTurn({
    threadId: 'chat-1',
    nativeThreadId: 'codex-thread-1',
    directory: '/work',
    selection,
    permission: 'full-access',
    message: { id: 'u1', text: 'run', files: [] },
  });
  await waitFor(() => events.some((event) => event.type === 'turn.completed'));
  assert.deepEqual(
    events.map((event) => event.type),
    ['tool.started', 'tool.input', 'tool.completed', 'tool.started', 'tool.input', 'tool.completed', 'turn.completed'],
  );
  const shellStart = events[0];
  assert.equal(shellStart.name, 'shell');
  assert.deepEqual(shellStart.input ?? events[1].input, { command: 'echo hi' });
  const shellDone = events[2];
  assert.deepEqual(shellDone.content, [{ type: 'text', text: 'hi\n' }]);
  const writeStart = events[3];
  assert.equal(writeStart.name, 'write');
  assert.deepEqual(events[4].input, { filePath: 'src/a.js' });
  const writeDone = events[5];
  assert.deepEqual(writeDone.metadata.files, [
    { file: 'src/a.js', path: 'src/a.js', status: 'modified', patch: '@@ -1 +1 @@\n-old\n+new' },
  ]);
  assert.ok(events.every((event) => event.threadId === 'chat-1'));
});

test('command approval server request holds turn until respond sends acceptForSession/decline', async (t) => {
  const { provider, readLog } = await makeProvider(t, {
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
          serverRequest: {
            id: 901,
            method: 'item/fileChange/requestApproval',
            params: {
              threadId: 'codex-thread-1',
              turnId: 'turn-1',
              itemId: 'fc-1',
              reason: 'edit',
              startedAtMs: 124,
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
  const events = [];
  const stream = await provider.connectEvents({ onEvent: (event) => events.push(event), onLost: () => {} });
  t.after(() => stream.close());
  const selection = { instanceId: 'codex', providerID: 'codex', id: 'gpt-6-luna' };
  await provider.openThread({
    threadId: 'chat-1',
    nativeThreadId: null,
    directory: '/work',
    selection,
    permission: 'supervised',
  });
  await provider.startTurn({
    threadId: 'chat-1',
    nativeThreadId: 'codex-thread-1',
    directory: '/work',
    selection,
    permission: 'supervised',
    message: { id: 'u1', text: 'delete build', files: [] },
  });
  await waitFor(() => events.filter((event) => event.type === 'permission.requested').length === 1);
  const first = events.find((event) => event.type === 'permission.requested');
  assert.equal(first.threadId, 'chat-1');
  assert.equal(first.created, 123);
  assert.deepEqual(first.request, {
    id: 'codex-request:900',
    name: 'Run command',
    resources: ['rm -rf build', '/work', 'cleanup'],
    save: ['command'],
  });
  await provider.respond({
    threadId: 'chat-1',
    nativeThreadId: 'codex-thread-1',
    requestId: 'codex-request:900',
    decision: 'always',
  });
  await waitFor(() => events.filter((event) => event.type === 'permission.requested').length === 2);
  const second = events.filter((event) => event.type === 'permission.requested')[1];
  assert.equal(second.request.id, 'codex-request:901');
  assert.equal(second.request.name, 'Edit files');
  await provider.respond({
    threadId: 'chat-1',
    nativeThreadId: 'codex-thread-1',
    requestId: 'codex-request:901',
    decision: 'reject',
  });
  await waitFor(() => events.some((event) => event.type === 'turn.completed'));
  const log = await readLog();
  assert.deepEqual(log.find((entry) => entry.id === 900 && 'result' in entry).result, {
    decision: 'acceptForSession',
  });
  assert.deepEqual(log.find((entry) => entry.id === 901 && 'result' in entry).result, {
    decision: 'decline',
  });
  assert.equal(
    log.some((entry) => entry.method === 'turn/completed' && entry.id === 900),
    false,
  );
});

test('requestUserInput maps questions/answers and dismissal', async (t) => {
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
  const runCase = async (answers) => {
    const { provider, readLog } = await makeProvider(t, {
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
    const events = [];
    const stream = await provider.connectEvents({ onEvent: (event) => events.push(event), onLost: () => {} });
    t.after(() => stream.close());
    const selection = { instanceId: 'codex', providerID: 'codex', id: 'gpt-6-luna' };
    await provider.openThread({
      threadId: 'chat-1',
      nativeThreadId: null,
      directory: '/work',
      selection,
      permission: 'supervised',
    });
    await provider.startTurn({
      threadId: 'chat-1',
      nativeThreadId: 'codex-thread-1',
      directory: '/work',
      selection,
      permission: 'supervised',
      message: { id: 'u1', text: 'ask me', files: [] },
    });
    await waitFor(() => events.some((event) => event.type === 'question.requested'));
    const question = events.find((event) => event.type === 'question.requested');
    assert.equal(question.threadId, 'chat-1');
    assert.equal(question.request.id, 'codex-request:910');
    assert.equal(question.request.title, 'Input requested');
    assert.deepEqual(question.request.questions, [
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
    await provider.respond({
      threadId: 'chat-1',
      nativeThreadId: 'codex-thread-1',
      requestId: 'codex-request:910',
      answers,
    });
    await waitFor(() => events.some((event) => event.type === 'turn.completed'));
    const log = await readLog();
    return log.find((entry) => entry.id === 910 && 'result' in entry).result;
  };
  assert.deepEqual(await runCase({ choice: 'A', free: 'custom' }), {
    answers: { choice: { answers: ['A'] }, free: { answers: ['custom'] } },
  });
  assert.deepEqual(await runCase(null), { answers: {} });
});

test('steer uses active turn id and rejects when no active turn', async (t) => {
  const { provider, readLog } = await makeProvider(t, {
    responses: {
      'thread/start': { thread: { id: 'codex-thread-1' } },
      'turn/start': { turn: { id: 'turn-1' } },
      'turn/steer': {},
    },
  });
  const events = [];
  const stream = await provider.connectEvents({ onEvent: (event) => events.push(event), onLost: () => {} });
  t.after(() => stream.close());
  const selection = { instanceId: 'codex', providerID: 'codex', id: 'gpt-6-luna' };
  await provider.openThread({
    threadId: 'chat-1',
    nativeThreadId: null,
    directory: '/work',
    selection,
    permission: 'full-access',
  });
  await provider.startTurn({
    threadId: 'chat-1',
    nativeThreadId: 'codex-thread-1',
    directory: '/work',
    selection,
    permission: 'full-access',
    message: { id: 'u1', text: 'work', files: [] },
  });
  await provider.steer({
    threadId: 'chat-1',
    nativeThreadId: 'codex-thread-1',
    steerId: 'steer-1',
    message: { text: 'more', files: [{ uri: 'data:image/png;base64,abc' }] },
  });
  const log = await readLog();
  assert.deepEqual(log.find((entry) => entry.method === 'turn/steer').params, {
    threadId: 'codex-thread-1',
    expectedTurnId: 'turn-1',
    input: [
      { type: 'text', text: 'more' },
      { type: 'image', url: 'data:image/png;base64,abc' },
    ],
    clientUserMessageId: 'steer-1',
  });
  assert.deepEqual(
    events.filter((event) => event.type === 'steer.delivered').map((event) => [event.threadId, event.steerId]),
    [['chat-1', 'steer-1']],
  );

  const idle = await makeProvider(t, {});
  await assert.rejects(
    idle.provider.steer({
      threadId: 'chat-1',
      nativeThreadId: 'codex-thread-1',
      steerId: 'steer-2',
      message: { text: 'late', files: [] },
    }),
    (error) => error.code === PROVIDER_ERROR_CODES.REQUEST_GONE && /steered/.test(error.message),
  );

  const rejected = await makeProvider(t, {
    responses: {
      'thread/start': { thread: { id: 'codex-thread-1' } },
      'turn/start': { turn: { id: 'turn-1' } },
      'turn/steer': { error: { code: -32600, message: 'no active turn to steer' } },
    },
  });
  await rejected.provider.openThread({
    threadId: 'chat-r',
    nativeThreadId: null,
    directory: '/work',
    selection,
    permission: 'full-access',
  });
  await rejected.provider.startTurn({
    threadId: 'chat-r',
    nativeThreadId: 'codex-thread-1',
    directory: '/work',
    selection,
    permission: 'full-access',
    message: { id: 'u1', text: 'work', files: [] },
  });
  await assert.rejects(
    rejected.provider.steer({
      threadId: 'chat-r',
      nativeThreadId: 'codex-thread-1',
      steerId: 'steer-3',
      message: { text: 'more', files: [] },
    }),
    (error) => error.code === PROVIDER_ERROR_CODES.REQUEST_GONE,
  );
});

test('compact emits manual compaction events and handles failure', async (t) => {
  const { provider } = await makeProvider(t, {
    responses: {
      'thread/start': { thread: { id: 'codex-thread-1' } },
      'thread/compact/start': {},
    },
    afterRequest: {
      'thread/compact/start': [
        {
          method: 'item/started',
          params: {
            threadId: 'codex-thread-1',
            item: { type: 'contextCompaction', id: 'c1' },
            startedAtMs: 2000,
          },
        },
        {
          method: 'item/completed',
          params: {
            threadId: 'codex-thread-1',
            item: { type: 'contextCompaction', id: 'c1' },
            completedAtMs: 2100,
          },
        },
        {
          method: 'turn/completed',
          params: { threadId: 'codex-thread-1', turn: { id: 'turn-c', status: 'completed' }, emittedAtMs: 2200 },
        },
      ],
    },
  });
  const events = [];
  const stream = await provider.connectEvents({ onEvent: (event) => events.push(event), onLost: () => {} });
  t.after(() => stream.close());
  const selection = { instanceId: 'codex', providerID: 'codex', id: 'gpt-6-luna' };
  await provider.openThread({
    threadId: 'chat-1',
    nativeThreadId: null,
    directory: '/work',
    selection,
    permission: 'full-access',
  });
  await provider.compact({
    threadId: 'chat-1',
    nativeThreadId: 'codex-thread-1',
    inputId: 'in-1',
    selection,
  });
  await waitFor(() => events.some((event) => event.type === 'turn.completed'));
  assert.deepEqual(
    events.map((event) => [event.type, event.reason, event.inputId ?? null]),
    [
      ['compaction.started', 'manual', 'in-1'],
      ['compaction.completed', 'manual', 'in-1'],
      ['turn.completed', undefined, null],
    ],
  );

  const missing = await makeProvider(t, {
    responses: {
      'thread/start': { thread: { id: 'codex-thread-1' } },
      'thread/compact/start': { error: { code: -32000, message: 'no rollout found for thread' } },
    },
  });
  await missing.provider.openThread({
    threadId: 'chat-m',
    nativeThreadId: null,
    directory: '/work',
    selection,
    permission: 'full-access',
  });
  await assert.rejects(
    missing.provider.compact({
      threadId: 'chat-m',
      nativeThreadId: 'codex-thread-1',
      inputId: 'in-2',
      selection,
    }),
    (error) => error.code === PROVIDER_ERROR_CODES.NOT_FOUND,
  );

  const failed = await makeProvider(t, {
    responses: {
      'thread/start': { thread: { id: 'codex-thread-1' } },
      'thread/compact/start': {},
    },
    afterRequest: {
      'thread/compact/start': [
        {
          method: 'turn/completed',
          params: {
            threadId: 'codex-thread-1',
            turn: { id: 'turn-c', status: 'failed', error: { message: 'context too small' } },
            emittedAtMs: 2300,
          },
        },
      ],
    },
  });
  const failedEvents = [];
  const failedStream = await failed.provider.connectEvents({
    onEvent: (event) => failedEvents.push(event),
    onLost: () => {},
  });
  t.after(() => failedStream.close());
  await failed.provider.openThread({
    threadId: 'chat-f',
    nativeThreadId: null,
    directory: '/work',
    selection,
    permission: 'full-access',
  });
  await failed.provider.compact({
    threadId: 'chat-f',
    nativeThreadId: 'codex-thread-1',
    inputId: 'in-3',
    selection,
  });
  await waitFor(() => failedEvents.some((event) => event.type === 'turn.completed'));
  assert.deepEqual(
    failedEvents.map((event) => [event.type, event.reason, event.inputId ?? null]),
    [
      ['compaction.started', 'manual', 'in-3'],
      ['compaction.failed', 'manual', 'in-3'],
      ['turn.completed', undefined, null],
    ],
  );
  assert.equal(failedEvents.at(-1).status, 'failed');
});

test('forkThread registers target mapping and removeThread deletes best effort', async (t) => {
  const { provider, readLog } = await makeProvider(t, {
    responses: {
      'thread/start': { thread: { id: 'codex-thread-1' } },
      'thread/fork': { thread: { id: 'forked-1' } },
      'thread/delete': {},
    },
    afterRequest: {
      'thread/fork': [
        {
          method: 'item/agentMessage/delta',
          params: { threadId: 'forked-1', itemId: 'msg-9', delta: 'forked', emittedAtMs: 1 },
          delayMs: 20,
        },
      ],
    },
  });
  const events = [];
  const stream = await provider.connectEvents({ onEvent: (event) => events.push(event), onLost: () => {} });
  t.after(() => stream.close());
  const selection = { instanceId: 'codex', providerID: 'codex', id: 'gpt-6-luna' };
  await provider.openThread({
    threadId: 'chat-1',
    nativeThreadId: 'codex-thread-1',
    directory: '/work',
    selection,
    permission: 'full-access',
  });
  const forked = await provider.forkThread({
    sourceThreadId: 'chat-1',
    sourceNativeThreadId: 'codex-thread-1',
    before: 'turn-1',
    targetThreadId: 'chat-2',
    directory: '/work',
    selection,
    permission: 'full-access',
  });
  assert.deepEqual(forked, { nativeThreadId: 'forked-1' });
  await waitFor(() => events.some((event) => event.type === 'text.delta' && event.threadId === 'chat-2'));
  const delta = events.find((event) => event.type === 'text.delta' && event.threadId === 'chat-2');
  assert.equal(delta.delta, 'forked');
  const log = await readLog();
  assert.deepEqual(log.find((entry) => entry.method === 'thread/fork').params, {
    threadId: 'codex-thread-1',
    excludeTurns: true,
  });
  await provider.removeThread({ threadId: 'chat-2', nativeThreadId: 'forked-1' });
  assert.deepEqual((await readLog()).find((entry) => entry.method === 'thread/delete').params, {
    threadId: 'forked-1',
  });
  const countAfterRemove = events.length;
  await provider.rpc.request('thread/delete', { threadId: 'unknown' }).catch(() => {});
  assert.ok(events.length >= countAfterRemove);

  const errors = await makeProvider(t, {
    responses: {
      'thread/start': { thread: { id: 'codex-thread-2' } },
      'thread/delete': { error: { code: -32000, message: 'boom' } },
    },
  });
  await errors.provider.openThread({
    threadId: 'chat-e',
    nativeThreadId: null,
    directory: '/work',
    selection,
    permission: 'full-access',
  });
  await errors.provider.removeThread({ threadId: 'chat-e', nativeThreadId: 'codex-thread-2' });
});

test('generateText uses an ephemeral read-only thread and returns final answer text', async (t) => {
  const { provider, readLog } = await makeProvider(t, {
    responses: {
      'thread/start': { thread: { id: 'ephemeral-1' } },
      'turn/start': { turn: { id: 'text-turn-1' } },
    },
    afterRequest: {
      'turn/start': [
        {
          method: 'item/agentMessage/delta',
          params: { threadId: 'ephemeral-1', itemId: 'm-commentary', delta: 'draft', emittedAtMs: 10 },
        },
        {
          method: 'item/completed',
          params: {
            threadId: 'ephemeral-1',
            item: { type: 'agentMessage', id: 'm-commentary', text: 'draft', phase: 'commentary' },
            completedAtMs: 20,
          },
        },
        {
          method: 'item/agentMessage/delta',
          params: { threadId: 'ephemeral-1', itemId: 'm-final', delta: 'do', emittedAtMs: 30 },
        },
        {
          method: 'item/agentMessage/delta',
          params: { threadId: 'ephemeral-1', itemId: 'm-final', delta: 'ne', emittedAtMs: 31 },
        },
        {
          method: 'item/completed',
          params: {
            threadId: 'ephemeral-1',
            item: { type: 'agentMessage', id: 'm-final', text: 'done', phase: 'final_answer' },
            completedAtMs: 40,
          },
        },
        {
          method: 'turn/completed',
          params: { threadId: 'ephemeral-1', turn: { id: 'text-turn-1', status: 'completed' }, emittedAtMs: 50 },
        },
      ],
    },
  });
  const chatEvents = [];
  const stream = await provider.connectEvents({ onEvent: (event) => chatEvents.push(event), onLost: () => {} });
  t.after(() => stream.close());
  const selection = { instanceId: 'codex', driver: 'codex', providerID: 'codex', id: 'gpt-6-luna', variant: 'high' };
  const text = await provider.generateText({ directory: '/work', selection, prompt: 'Summarize' });
  assert.equal(text, 'done');
  await waitFor(async () => (await readLog()).some((entry) => entry.method === 'thread/unsubscribe'));
  assert.deepEqual(chatEvents, []);
  const log = await readLog();
  assert.deepEqual(log.find((entry) => entry.method === 'thread/start').params, {
    cwd: '/work',
    model: 'gpt-6-luna',
    ephemeral: true,
    approvalPolicy: 'never',
    approvalsReviewer: 'user',
    sandbox: 'read-only',
  });
  assert.deepEqual(log.find((entry) => entry.method === 'turn/start').params, {
    threadId: 'ephemeral-1',
    input: [{ type: 'text', text: 'Summarize' }],
    model: 'gpt-6-luna',
    effort: 'high',
    approvalPolicy: 'never',
    approvalsReviewer: 'user',
    sandboxPolicy: { type: 'readOnly', networkAccess: false },
    summary: 'auto',
  });
  assert.deepEqual(log.find((entry) => entry.method === 'thread/unsubscribe').params, {
    threadId: 'ephemeral-1',
  });
});

test('generateText rejects timeout and failed/interrupted turns', async (t) => {
  const selection = { instanceId: 'codex', providerID: 'codex', id: 'gpt-6-luna' };

  const slow = await makeProvider(t, {
    responses: {
      'thread/start': { thread: { id: 'ephemeral-slow' } },
      'turn/start': { turn: { id: 'turn-slow' } },
    },
    afterRequest: {
      'turn/start': [
        {
          delayMs: 150,
          method: 'turn/completed',
          params: { threadId: 'ephemeral-slow', turn: { id: 'turn-slow', status: 'completed' } },
        },
      ],
    },
  });
  await assert.rejects(
    slow.provider.generateText({ directory: '/work', selection, prompt: 'slow', timeoutMs: 30 }),
    /did not reply in time/,
  );
  await waitFor(async () =>
    (await slow.readLog()).some(
      (entry) => entry.method === 'turn/interrupt' && entry.params?.threadId === 'ephemeral-slow',
    ),
  );
  assert.ok(
    (await slow.readLog()).some((entry) => entry.method === 'turn/interrupt' && entry.params?.turnId === 'turn-slow'),
  );

  const failed = await makeProvider(t, {
    responses: {
      'thread/start': { thread: { id: 'ephemeral-failed' } },
      'turn/start': { turn: { id: 'turn-failed' } },
    },
    afterRequest: {
      'turn/start': [
        {
          method: 'turn/completed',
          params: {
            threadId: 'ephemeral-failed',
            turn: { id: 'turn-failed', status: 'failed', error: { message: 'quota exceeded' } },
          },
        },
      ],
    },
  });
  await assert.rejects(
    failed.provider.generateText({ directory: '/work', selection, prompt: 'fail', timeoutMs: 1000 }),
    /quota exceeded/,
  );

  const interrupted = await makeProvider(t, {
    responses: {
      'thread/start': { thread: { id: 'ephemeral-interrupted' } },
      'turn/start': { turn: { id: 'turn-interrupted' } },
    },
    afterRequest: {
      'turn/start': [
        {
          method: 'turn/completed',
          params: { threadId: 'ephemeral-interrupted', turn: { id: 'turn-interrupted', status: 'interrupted' } },
        },
      ],
    },
  });
  await assert.rejects(
    interrupted.provider.generateText({ directory: '/work', selection, prompt: 'stop', timeoutMs: 1000 }),
    /stopped while generating/,
  );
});

test('usageLimits reads account/rateLimits/read and maps windows plus reset credits', async (t) => {
  const { provider, readLog } = await makeProvider(t, {
    account: { type: 'chatgpt', planType: 'plus', email: 'secret@example.com', userId: 'secret-id' },
    responses: {
      'account/rateLimits/read': {
        rateLimits: {
          planType: 'plus',
          primary: { usedPercent: 10, resetsAt: 1767225600, windowDurationMins: 300 },
          secondary: { usedPercent: 20, resetsAt: 1767820000, windowDurationMins: 10080 },
        },
        rateLimitResetCredits: {
          availableCount: 1,
          credits: [{ status: 'available', expiresAt: 1767225600 }],
        },
      },
    },
  });
  const result = await provider.usageLimits({ now: () => Date.UTC(2026, 11, 31) });
  assert.equal(result.checkedAt, '2026-12-31T00:00:00.000Z');
  assert.deepEqual(
    result.windows.map((w) => [w.id, w.kind, w.usedPercent]),
    [
      ['primary', 'session', 10],
      ['secondary', 'weekly', 20],
    ],
  );
  assert.deepEqual(result.resetCredits, { availableCount: 1, nextExpiresAt: '2026-01-01T00:00:00.000Z' });
  assert.equal(result.unavailable, null);
  assert.equal(JSON.stringify(result).includes('secret@example.com'), false);
  assert.equal(JSON.stringify(result).includes('secret-id'), false);
  assert.equal(
    (await readLog()).some((f) => f.method === 'account/rateLimits/read'),
    true,
  );
});

test('usageLimits reports signed-out and non-chatgpt accounts as unsupported', async (t) => {
  const signedOut = await makeProvider(t, { account: 'none' });
  const signedOutResult = await signedOut.provider.usageLimits({ now: () => 0 });
  assert.deepEqual(signedOutResult.unavailable, {
    reason: 'unsupported',
    message: 'Codex is not signed in. Run `codex login` to see Codex limits.',
  });
  assert.deepEqual(signedOutResult.windows, []);

  const apiKey = await makeProvider(t, { account: { type: 'apiKey' } });
  const apiKeyResult = await apiKey.provider.usageLimits({ now: () => 0 });
  assert.deepEqual(apiKeyResult.unavailable, {
    reason: 'unsupported',
    message: 'Codex limits are available with a ChatGPT sign-in.',
  });
  assert.deepEqual(apiKeyResult.windows, []);
});

test('usageLimits maps RPC errors and missing snapshots to probeFailed', async (t) => {
  const failing = await makeProvider(t, {
    responses: { 'account/rateLimits/read': { error: { code: -32000, message: 'boom' } } },
  });
  const failedResult = await failing.provider.usageLimits({ now: () => 0 });
  assert.deepEqual(failedResult.unavailable, {
    reason: 'probeFailed',
    message: 'Codex could not read usage (JSON-RPC -32000).',
  });
  assert.deepEqual(failedResult.windows, []);

  const empty = await makeProvider(t, { responses: { 'account/rateLimits/read': {} } });
  const emptyResult = await empty.provider.usageLimits({ now: () => 0 });
  assert.deepEqual(emptyResult.unavailable, {
    reason: 'probeFailed',
    message: 'Codex did not answer the usage request.',
  });
});

test('registry routes usageLimits and resolves undefined for providers without it', async () => {
  const registry = new ProviderRegistry([{ instanceId: 'fake', driver: 'fake', capabilities: {} }]);
  assert.equal(await registry.usageLimits({ instanceId: 'fake' }), undefined);
});

test('usageLimits enforces one timeout budget across the account and rate-limit reads', async () => {
  const delayed = (ms, value, timeout) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(value), ms);
      if (typeof timeout === 'number' && timeout < ms) {
        setTimeout(() => {
          clearTimeout(timer);
          reject(new Error('request timed out'));
        }, timeout);
      }
    });
  const rpc = {
    start: async () => {},
    close: () => {},
    notify: () => true,
    onNotification: () => () => {},
    onRequest: () => () => {},
    onExit: () => () => {},
    request: (method, params, { timeout } = {}) => {
      if (method === 'initialize') {
        return Promise.resolve({ userAgent: 'golemcode/0.179.0 (Test)', codexHome: '/tmp/codex' });
      }
      if (method === 'account/read') {
        return delayed(70, { account: { type: 'chatgpt' } }, timeout);
      }
      if (method === 'account/rateLimits/read') {
        return delayed(
          70,
          { rateLimits: { planType: 'plus', primary: { usedPercent: 10, windowDurationMins: 300 } } },
          timeout,
        );
      }
      return Promise.reject(new Error(`unexpected ${method}`));
    },
  };
  const provider = new CodexProvider({ rpc });
  try {
    const startedAt = Date.now();
    const result = await provider.usageLimits({ timeoutMs: 100 });
    const elapsed = Date.now() - startedAt;
    // Two 70ms reads cannot both fit a single 100ms budget: the second read
    // gets only the remainder, so the section degrades instead of succeeding late.
    assert.deepEqual(result.unavailable, {
      reason: 'probeFailed',
      message: 'Codex did not answer the usage request.',
    });
    assert.equal(elapsed < 140, true);
  } finally {
    provider.close();
  }
});

test('Codex registers only the calling thread’s GolemCode MCP server on start and resume', async (t) => {
  const { provider, readLog } = await makeProvider(t, {
    responses: {
      'thread/start': { thread: { id: 'new-first' } },
      'thread/resume': { thread: { id: 'persisted-second' } },
      'turn/start': { turn: { id: 'turn-second' } },
    },
  });
  const selection = { id: 'gpt-6-astra' };
  const mcpServer = (name) => ({
    name,
    url: 'http://127.0.0.1:1234/mcp',
    headers: { Authorization: 'Bearer test-' + name },
  });
  const expectedConfig = ({ name, url, headers }) => ({
    mcp_servers: { [name]: { url, http_headers: headers } },
  });
  const firstServer = mcpServer('golemcode-first');
  const secondServer = mcpServer('golemcode-second');

  await provider.openThread({ threadId: 'first', selection, mcpServer: firstServer });
  await provider.startTurn({
    threadId: 'second',
    nativeThreadId: 'persisted-second',
    selection,
    message: { text: 'Resume' },
    mcpServer: secondServer,
  });

  const log = await readLog();
  assert.deepEqual(log.find(({ method }) => method === 'thread/start').params.config, expectedConfig(firstServer));
  assert.deepEqual(log.find(({ method }) => method === 'thread/resume').params.config, expectedConfig(secondServer));
});

test('native answer start rejects an active Codex thread before sending another turn', async (t) => {
  const { provider, readLog } = await makeProvider(t, {
    responses: {
      'thread/start': { thread: { id: 'codex-thread-1' } },
      'turn/start': { turn: { id: 'turn-1' } },
    },
  });
  const threadId = 'chat-1';
  const selection = { instanceId: 'codex', providerID: 'codex', id: 'gpt-6-luna' };
  const { nativeThreadId } = await provider.openThread({ threadId, selection, directory: '/work' });
  const input = { threadId, nativeThreadId, selection, message: { text: 'Test prompt' } };
  await provider.startTurn(input);
  await assert.rejects(provider.startTurn({ ...input, requireIdleThread: true }), { code: 'provider.thread_busy' });
  const log = await readLog();
  assert.equal(log.filter(({ method }) => method === 'turn/start').length, 1);
});
