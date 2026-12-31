import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasUnsavedWorkflowEdits } from '../src/renderer/lib/workflowClose.js';

test('missing or clean workflow docs do not block close', () => {
  assert.equal(hasUnsavedWorkflowEdits(undefined), false);
  assert.equal(hasUnsavedWorkflowEdits(null), false);
  assert.equal(hasUnsavedWorkflowEdits({}), false);
  assert.equal(hasUnsavedWorkflowEdits({ a: { id: 'a', dirty: false } }), false);
  assert.equal(hasUnsavedWorkflowEdits({ a: { id: 'a', revision: 3 } }), false);
});

test('dirty local docs and explicitly edited docs block close', () => {
  assert.equal(hasUnsavedWorkflowEdits({ a: { dirty: true } }), true);
  assert.equal(hasUnsavedWorkflowEdits({ a: { edited: true } }), true);
  assert.equal(
    hasUnsavedWorkflowEdits({ a: { revision: 2 }, b: { dirty: true, name: 'Unsaved' } }),
    true,
  );
});

test('a dirty agent draft with a run id is not a local edit unless edited', () => {
  assert.equal(hasUnsavedWorkflowEdits({ a: { dirty: true, runId: 'run-1' } }), false);
  assert.equal(hasUnsavedWorkflowEdits({ a: { dirty: true, runId: 'run-1', edited: true } }), true);
});
