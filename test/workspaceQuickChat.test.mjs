import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveWorkspaceSendModel, workspaceQuickSendInput } from '../src/renderer/lib/workspaceQuickChat.js';

const models = [
  { instanceId: 'opencode', providerID: 'test', id: 'demo', variants: ['low', 'high'] },
  { instanceId: 'opencode', providerID: 'test', id: 'other', variants: [] },
  { instanceId: 'codex', providerID: 'test', id: 'demo', variants: ['low'] },
];
const fallbackModel = models[0];

test('resolveWorkspaceSendModel prefers a valid thread selection then fallback', () => {
  assert.deepEqual(
    resolveWorkspaceSendModel({
      selection: { providerID: 'test', id: 'other' },
      models,
      fallbackModel,
      fallbackVariant: 'high',
    }),
    { model: models[1], variant: '' },
  );
  assert.deepEqual(
    resolveWorkspaceSendModel({
      selection: { providerID: 'test', id: 'demo', variant: 'high' },
      models,
      fallbackModel,
      fallbackVariant: '',
    }),
    { model: models[0], variant: 'high' },
  );
  assert.deepEqual(resolveWorkspaceSendModel({ selection: null, models, fallbackModel, fallbackVariant: 'high' }), {
    model: models[0],
    variant: 'high',
  });
  assert.deepEqual(
    resolveWorkspaceSendModel({
      selection: { providerID: 'gone', id: 'x' },
      models,
      fallbackModel: models[1],
      fallbackVariant: 'bogus',
    }),
    { model: models[1], variant: '' },
  );
  assert.equal(resolveWorkspaceSendModel({ selection: null, models: [], fallbackModel: null }), null);
});

test('resolveWorkspaceSendModel distinguishes provider instances with the same provider id and model', () => {
  assert.deepEqual(
    resolveWorkspaceSendModel({
      selection: { instanceId: 'codex', providerID: 'test', id: 'demo', variant: 'low' },
      models,
      fallbackModel,
      fallbackVariant: 'high',
    }),
    { model: models[2], variant: 'low' },
  );
  assert.deepEqual(
    workspaceQuickSendInput({
      chatId: 'root-b',
      text: 'x',
      model: { id: 'demo', providerID: 'test', instanceId: 'codex' },
      variant: 'low',
    }),
    {
      chatId: 'root-b',
      text: 'x',
      model: { id: 'demo', providerID: 'test', instanceId: 'codex', variant: 'low' },
      mode: 'steer',
    },
  );
});

test('workspaceQuickSendInput trims text and builds a steer-mode chatId payload', () => {
  assert.deepEqual(
    workspaceQuickSendInput({
      chatId: 'root-b',
      text: '  Follow up  ',
      model: { id: 'demo', providerID: 'test' },
      variant: 'high',
    }),
    {
      chatId: 'root-b',
      text: 'Follow up',
      model: { id: 'demo', providerID: 'test', instanceId: 'opencode', variant: 'high' },
      mode: 'steer',
    },
  );
  assert.deepEqual(
    workspaceQuickSendInput({ chatId: 'root-b', text: 'x', model: { id: 'demo', providerID: 'test' }, variant: '' })
      .model,
    { id: 'demo', providerID: 'test', instanceId: 'opencode' },
  );
  assert.equal(
    workspaceQuickSendInput({ chatId: 'root-b', text: '   ', model: { id: 'demo', providerID: 'test' } }),
    null,
  );
  assert.equal(workspaceQuickSendInput({ chatId: 'root-b', text: 'x', model: null }), null);
  assert.equal(workspaceQuickSendInput({ chatId: '', text: 'x', model: { id: 'demo', providerID: 'test' } }), null);
});
