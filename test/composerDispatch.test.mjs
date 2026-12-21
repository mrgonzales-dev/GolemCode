import assert from 'node:assert/strict';
import { test } from 'node:test';
import { composerSubmitRoute, resolveComposerDispatch } from '../src/renderer/lib/composerDispatch.js';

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

test('spawn mode always dispatches spawn regardless of running state or alternate', () => {
  assert.equal(resolveComposerDispatch({ running: false, canSteer: true, spawnMode: true }), 'spawn');
  assert.equal(resolveComposerDispatch({ running: true, canSteer: true, spawnMode: true }), 'spawn');
  assert.equal(resolveComposerDispatch({ running: true, canSteer: false, alternate: true, spawnMode: true }), 'spawn');
});

test('composerSubmitRoute prefers question, queued edit, command, then spawn', () => {
  assert.equal(
    composerSubmitRoute({ questionActive: true, editingQueued: true, inlineCommand: 'clear', spawnMode: true }),
    'question',
  );
  assert.equal(composerSubmitRoute({ editingQueued: true, inlineCommand: 'clear', spawnMode: true }), 'queued-edit');
  assert.equal(composerSubmitRoute({ inlineCommand: 'spawn', spawnMode: true }), 'command');
  assert.equal(composerSubmitRoute({ spawnMode: true }), 'spawn');
  assert.equal(composerSubmitRoute({}), 'message');
});
