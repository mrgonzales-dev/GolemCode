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
  assert.equal(capabilities.mcp, false);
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
  assert.equal(snapshot.capabilities.mcp, false);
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
