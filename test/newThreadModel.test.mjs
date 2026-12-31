import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveNewThreadModel } from '../src/renderer/lib/newThreadModel.js';

const automatic = { id: 'shared', providerID: 'test', instanceId: 'opencode', variants: [], isDefault: true };
const preferred = { id: 'shared', providerID: 'test', instanceId: 'codex', variants: ['high'] };
const preference = { ...preferred, variant: 'high' };

test('new-thread defaults match provider identity and supported effort', () => {
  assert.deepEqual(resolveNewThreadModel([automatic, preferred], preference), { model: preferred, variant: 'high' });
});

test('unavailable models fall back to automatic and unavailable effort uses the model default', () => {
  assert.deepEqual(resolveNewThreadModel([automatic], preference), { model: automatic, variant: '' });
  assert.deepEqual(resolveNewThreadModel([automatic, preferred], { ...preference, variant: 'low' }), {
    model: preferred,
    variant: '',
  });
  assert.deepEqual(resolveNewThreadModel([preferred, automatic], null), { model: automatic, variant: '' });
  assert.deepEqual(resolveNewThreadModel([], preference), { model: undefined, variant: '' });
});
