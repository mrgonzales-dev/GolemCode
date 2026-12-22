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
