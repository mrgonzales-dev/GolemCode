import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveWorkspaceSendModel, workspaceQuickSendInput } from '../src/renderer/lib/workspaceQuickChat.js';

const models = [
  { providerID: 'test', id: 'demo', variants: ['low', 'high'] },
  { providerID: 'test', id: 'other', variants: [] },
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
      model: { id: 'demo', providerID: 'test', variant: 'high' },
      mode: 'steer',
    },
  );
  assert.deepEqual(
    workspaceQuickSendInput({ chatId: 'root-b', text: 'x', model: { id: 'demo', providerID: 'test' }, variant: '' })
      .model,
    { id: 'demo', providerID: 'test' },
  );
  assert.equal(
    workspaceQuickSendInput({ chatId: 'root-b', text: '   ', model: { id: 'demo', providerID: 'test' } }),
    null,
  );
  assert.equal(workspaceQuickSendInput({ chatId: 'root-b', text: 'x', model: null }), null);
  assert.equal(workspaceQuickSendInput({ chatId: '', text: 'x', model: { id: 'demo', providerID: 'test' } }), null);
});
