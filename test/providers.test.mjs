import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupModelPickerProviders, providerInitials, providerView } from '../src/renderer/lib/providers.js';

test('providerView aliases OpenCode Go to the OpenCode provider', () => {
  assert.deepEqual(providerView('opencode-go'), { group: 'opencode', label: 'OpenCode' });
  assert.deepEqual(providerView('opencode'), { group: 'opencode', label: 'OpenCode' });
  assert.deepEqual(providerView('codex'), { group: 'codex', label: 'Codex' });
  assert.deepEqual(providerView('anthropic'), { group: 'anthropic', label: 'anthropic' });
  assert.deepEqual(providerView(undefined), { group: '', label: '' });
});

test('providerInitials builds compact provider badges', () => {
  assert.equal(providerInitials('Anthropic'), 'AN');
  assert.equal(providerInitials('Open Router'), 'OR');
  assert.equal(providerInitials(''), 'AI');
});

test('the model picker gives OpenCode Go its own group only when Go models are available', () => {
  const standard = { id: 'standard', providerID: 'opencode', driver: 'opencode', instanceId: 'opencode' };
  const go = { id: 'go', providerID: 'opencode-go', driver: 'opencode', instanceId: 'opencode' };
  const codex = { id: 'codex', providerID: 'openai', driver: 'codex' };
  assert.deepEqual(groupModelPickerProviders([standard, go, codex]), [
    { key: 'opencode', label: 'OpenCode', models: [standard] },
    { key: 'opencode-go', label: 'OpenCode Go', models: [go] },
    { key: 'codex', label: 'Codex', models: [codex] },
  ]);
  assert.deepEqual(
    groupModelPickerProviders([standard, codex]).map((group) => group.key),
    ['opencode', 'codex'],
  );
});
