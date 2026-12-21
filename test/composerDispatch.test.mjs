import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveComposerDispatch } from '../src/renderer/lib/composerDispatch.js';

test('idle composer always sends', () => {
  assert.equal(resolveComposerDispatch({ running: false, canSteer: true }), 'send');
  assert.equal(resolveComposerDispatch({ running: false, canSteer: true, alternate: true }), 'send');
});

test('running composer defaults to steer and flips with alternate', () => {
  assert.equal(resolveComposerDispatch({ running: true, canSteer: true }), 'steer');
  assert.equal(resolveComposerDispatch({ running: true, canSteer: true, alternate: true }), 'queue');
  assert.equal(resolveComposerDispatch({ running: true, canSteer: true, followUpBehavior: 'queue' }), 'queue');
  assert.equal(
    resolveComposerDispatch({ running: true, canSteer: true, followUpBehavior: 'queue', alternate: true }),
    'steer',
  );
});

test('non-steerable active turns always queue', () => {
  assert.equal(resolveComposerDispatch({ running: true, canSteer: false }), 'queue');
  assert.equal(resolveComposerDispatch({ running: true, canSteer: false, alternate: true }), 'queue');
});
