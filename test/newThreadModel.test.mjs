import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveComposerModel, resolveNewThreadModel, selectionInput } from '../src/renderer/lib/newThreadModel.js';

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

const enabledAuto = { id: 'auto', providerID: 'opencode', instanceId: 'opencode', variants: [], isDefault: true };
const enabledPro = { id: 'pro', providerID: 'opencode', instanceId: 'opencode', variants: ['high'] };
const enabledModels = [enabledAuto, enabledPro];
const disabledCodexPin = { instanceId: 'codex', providerID: 'openai', id: 'gpt-x', variant: 'high' };
const configuredDefault = { instanceId: 'opencode', providerID: 'opencode', id: 'pro', variant: 'high' };

test('resolveComposerModel falls back to the configured default for a disabled placeholder pin', () => {
  const resolved = resolveComposerModel({
    models: enabledModels,
    selection: disabledCodexPin,
    selectionDisabled: true,
    placeholder: true,
    isNewThread: true,
    newThreadDefault: configuredDefault,
  });
  assert.deepEqual(resolved, { model: enabledPro, variant: 'high' });

  const automatic = resolveComposerModel({
    models: enabledModels,
    selection: disabledCodexPin,
    selectionDisabled: true,
    placeholder: true,
    isNewThread: true,
    newThreadDefault: null,
  });
  assert.deepEqual(automatic, { model: enabledAuto, variant: '' });
});

test('resolveComposerModel preserves an enabled pin and falls back when its model left the catalog', () => {
  const pin = { instanceId: 'opencode', providerID: 'opencode', id: 'pro', variant: 'high' };
  const kept = resolveComposerModel({
    models: enabledModels,
    selection: pin,
    selectionDisabled: false,
    placeholder: true,
    isNewThread: true,
    newThreadDefault: configuredDefault,
  });
  assert.deepEqual(kept, { model: enabledPro, variant: 'high' });

  const stale = { instanceId: 'opencode', providerID: 'opencode', id: 'gone', variant: 'high' };
  const missing = resolveComposerModel({
    models: enabledModels,
    selection: stale,
    selectionDisabled: false,
    placeholder: true,
    isNewThread: true,
    newThreadDefault: configuredDefault,
  });
  assert.deepEqual(missing, { model: enabledAuto, variant: '' });
});

test('resolveComposerModel keeps the empty-catalog force-repick guard for disabled real threads', () => {
  const resolved = resolveComposerModel({
    models: enabledModels,
    selection: disabledCodexPin,
    selectionDisabled: true,
    placeholder: false,
    isNewThread: false,
    newThreadDefault: configuredDefault,
  });
  assert.deepEqual(resolved, { model: undefined, variant: '' });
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
