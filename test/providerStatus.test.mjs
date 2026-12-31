import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProviderRegistry } from '../src/engine/providers/registry.mjs';
import { createProviderHarness } from './helpers/providerHarness.mjs';

function readyOpenCode() {
  return createProviderHarness({
    instanceId: 'opencode',
    displayName: 'OpenCode',
    version: '2.6.4',
    models: [
      {
        id: 'opencode-go',
        instanceId: 'opencode',
        driver: 'opencode',
        providerID: 'opencode-go',
        providerName: 'OpenCode Go',
        name: 'OpenCode Go',
        variants: [],
        images: false,
      },
    ],
  });
}

test('signed-out Codex error snapshot leaves OpenCode models available and exposes neutral provider status', async () => {
  const opencode = readyOpenCode();
  const codex = createProviderHarness({
    instanceId: 'codex',
    driver: 'codex',
    displayName: 'Codex',
    models: [],
    capabilities: { cancelSteer: false, backgroundCompaction: false, forkBeforeTurn: false, mcp: false },
    catalogError: new Error('Codex is not signed in. Run `codex login` and refresh models.'),
  });
  const registry = new ProviderRegistry([opencode.provider, codex.provider]);
  const result = await registry.catalog({ directory: '/work' });
  assert.deepEqual(
    result.models.map((model) => model.id),
    ['opencode-go'],
  );
  const codexStatus = result.providers.find((provider) => provider.instanceId === 'codex');
  assert.equal(codexStatus.status, 'error');
  assert.equal(codexStatus.error, 'Codex is not signed in. Run `codex login` and refresh models.');
  assert.deepEqual(codexStatus.models, []);
  assert.equal(codexStatus.version, null);
  assert.equal(codexStatus.capabilities.mcp, false);
  const opencodeStatus = result.providers.find((provider) => provider.instanceId === 'opencode');
  assert.equal(opencodeStatus.status, 'ready');
  assert.equal(opencodeStatus.version, '2.6.4');
  assert.equal(JSON.stringify(result.providers).includes('auth.json'), false);
});

test('ready Codex snapshot exposes version, models, and capabilities without account identity', async () => {
  const opencode = readyOpenCode();
  const codex = createProviderHarness({
    instanceId: 'codex',
    driver: 'codex',
    displayName: 'Codex',
    version: '0.179.0',
    capabilities: { cancelSteer: false, backgroundCompaction: false, forkBeforeTurn: false, mcp: false },
    models: [
      {
        id: 'gpt-6-luna',
        instanceId: 'codex',
        driver: 'codex',
        providerID: 'codex',
        providerName: 'Codex',
        name: 'GPT-6-Luna',
        variants: ['low', 'medium'],
        images: true,
        isDefault: true,
      },
    ],
  });
  const registry = new ProviderRegistry([opencode.provider, codex.provider]);
  const result = await registry.catalog({ directory: '/work' });
  assert.deepEqual(
    result.models.map((model) => model.id),
    ['opencode-go', 'gpt-6-luna'],
  );
  const codexStatus = result.providers.find((provider) => provider.instanceId === 'codex');
  assert.equal(codexStatus.status, 'ready');
  assert.equal(codexStatus.version, '0.179.0');
  assert.equal(codexStatus.models.length, 1);
  assert.equal(codexStatus.capabilities.mcp, false);
  assert.equal(JSON.stringify(codexStatus).includes('@'), false);
});

test('disabled providers stay visible without requesting their catalogs', async () => {
  const opencode = readyOpenCode();
  let calls = 0;
  const codex = createProviderHarness({ instanceId: 'codex' });
  codex.provider.catalog = async () => {
    calls++;
    return { models: [] };
  };
  const registry = new ProviderRegistry([opencode.provider, codex.provider]);
  const result = await registry.catalog({ disabledInstanceIds: new Set(['codex']) });
  assert.equal(calls, 0);
  assert.deepEqual(
    result.models.map(({ id }) => id),
    ['opencode-go'],
  );
  assert.deepEqual(
    result.providers.map(({ enabled, status }) => [enabled, status]),
    [
      [true, 'ready'],
      [false, 'disabled'],
    ],
  );
});
