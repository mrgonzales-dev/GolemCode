import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_PROVIDER_INSTANCE,
  PROVIDER_ERROR_CODES,
  isProviderError,
  modelKey,
  providerCapabilities,
  providerError,
  sameSelection,
  selectionInstanceId,
  selectionKey,
} from '../src/engine/providers/contracts.mjs';

test('legacy selections resolve to the default provider instance and keys include instanceId', () => {
  assert.equal(DEFAULT_PROVIDER_INSTANCE, 'opencode');
  assert.equal(selectionInstanceId({ providerID: 'openai', id: 'gpt-5' }), 'opencode');
  assert.equal(selectionInstanceId({ instanceId: 'codex', providerID: 'codex', id: 'gpt-6' }), 'codex');
  assert.equal(
    selectionKey({ instanceId: 'codex', providerID: 'codex', id: 'gpt-6', variant: 'high' }),
    selectionKey({ providerID: 'codex', instanceId: 'codex', id: 'gpt-6', variant: 'high' }),
  );
  assert.equal(
    sameSelection({ providerID: 'openai', id: 'x' }, { instanceId: 'opencode', providerID: 'openai', id: 'x' }),
    true,
  );
  assert.equal(
    sameSelection(
      { instanceId: 'codex', providerID: 'codex', id: 'x' },
      { instanceId: 'opencode', providerID: 'codex', id: 'x' },
    ),
    false,
  );
  assert.notEqual(
    modelKey({ instanceId: 'codex', providerID: 'codex', id: 'x' }),
    modelKey({ instanceId: 'other', providerID: 'codex', id: 'x' }),
  );
});

test('providerError carries a neutral code and capabilities have exact defaults', () => {
  const error = providerError(PROVIDER_ERROR_CODES.NOT_FOUND, 'gone', { status: 404 });
  assert.equal(error.message, 'gone');
  assert.equal(error.code, 'provider.not_found');
  assert.equal(error.status, 404);
  assert.equal(isProviderError(error, 'provider.not_found'), true);
  assert.equal(isProviderError(error, 'provider.thread_busy'), false);
  assert.deepEqual(providerCapabilities(), {
    steering: true,
    cancelSteer: true,
    questions: true,
    permissions: ['supervised', 'auto-accept-edits', 'full-access'],
    manualCompaction: true,
    automaticCompaction: true,
    backgroundCompaction: false,
    fork: true,
    forkBeforeTurn: false,
    textGeneration: true,
    mcp: true,
  });
  assert.equal(providerCapabilities({ forkBeforeTurn: false }).forkBeforeTurn, false);
});
