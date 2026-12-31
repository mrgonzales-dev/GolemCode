import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveNewThreadModel, selectionInput } from '../src/renderer/lib/newThreadModel.js';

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

test('selectionInput builds the IPC selection and rejects a missing model', () => {
  assert.deepEqual(selectionInput({ id: 'm', providerID: 'p', instanceId: 'i' }, 'high'), {
    id: 'm',
    providerID: 'p',
    instanceId: 'i',
    variant: 'high',
  });
  assert.deepEqual(selectionInput({ id: 'm', providerID: 'p', instanceId: 'i' }), {
    id: 'm',
    providerID: 'p',
    instanceId: 'i',
    variant: '',
  });
  assert.equal(selectionInput(null, 'high'), null);
  assert.equal(selectionInput({}, 'high'), null);
});
