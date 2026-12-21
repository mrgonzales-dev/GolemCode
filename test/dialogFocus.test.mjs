import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextFocusIndex } from '../src/renderer/lib/dialogFocus.js';

test('nextFocusIndex moves forward and backward with wrap', () => {
  assert.equal(nextFocusIndex(3, 0, false), 1);
  assert.equal(nextFocusIndex(3, 2, false), 0);
  assert.equal(nextFocusIndex(3, 0, true), 2);
  assert.equal(nextFocusIndex(3, 2, true), 1);
});

test('nextFocusIndex enters the list when focus is on the dialog surface', () => {
  assert.equal(nextFocusIndex(3, -1, false), 0);
  assert.equal(nextFocusIndex(3, -1, true), 2);
  assert.equal(nextFocusIndex(3, 99, false), 0);
});

test('nextFocusIndex handles empty and single-item lists', () => {
  assert.equal(nextFocusIndex(0, -1, false), 0);
  assert.equal(nextFocusIndex(1, 0, false), 0);
  assert.equal(nextFocusIndex(1, 0, true), 0);
});
