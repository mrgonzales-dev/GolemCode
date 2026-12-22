import assert from 'node:assert/strict';
import { test } from 'node:test';
import { providerInitials, providerView } from '../src/renderer/lib/providers.js';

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
