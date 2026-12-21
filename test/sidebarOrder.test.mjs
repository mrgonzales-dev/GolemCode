import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CHAT_DRAG_TYPE,
  PROJECT_DRAG_TYPE,
  dropPlacement,
  moveOrder,
  orderByPreference,
} from '../src/renderer/lib/sidebarOrder.js';

test('drag mime types are stable custom types', () => {
  assert.equal(PROJECT_DRAG_TYPE, 'application/x-golemcode-project');
  assert.equal(CHAT_DRAG_TYPE, 'application/x-golemcode-chat');
});

test('orderByPreference keeps unarranged items first and arranges known ids', () => {
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.deepEqual(
    orderByPreference(items, []).map((item) => item.id),
    ['a', 'b', 'c'],
  );
  assert.deepEqual(
    orderByPreference(items, ['c', 'missing', 'a', 'c']).map((item) => item.id),
    ['b', 'c', 'a'],
  );
  assert.deepEqual(
    orderByPreference([{ id: 'x' }, { id: 'y' }], ['y', 'x'], (item) => item.id).map((item) => item.id),
    ['y', 'x'],
  );
});

test('moveOrder moves before/after a target and returns null for no-ops', () => {
  assert.deepEqual(moveOrder(['a', 'b', 'c'], 'a', 'c', 'after'), ['b', 'c', 'a']);
  assert.deepEqual(moveOrder(['a', 'b', 'c'], 'c', 'a', 'before'), ['c', 'a', 'b']);
  assert.deepEqual(moveOrder(['a', 'b', 'c'], 'c', 'a', 'after'), ['a', 'c', 'b']);
  assert.equal(moveOrder(['a', 'b', 'c'], 'a', 'b', 'before'), null);
  assert.equal(moveOrder(['a', 'b', 'c'], 'a', 'a', 'after'), null);
  assert.equal(moveOrder(['a', 'b'], 'missing', 'b', 'after'), null);
  assert.equal(moveOrder(['a', 'b'], 'a', 'missing', 'after'), null);
  assert.equal(moveOrder(['a', 'b'], 'a', 'b', 'sideways'), null);
});

test('dropPlacement splits rows at their vertical midpoint', () => {
  assert.equal(dropPlacement(0, 10, 20), 'before');
  assert.equal(dropPlacement(19.9, 10, 20), 'before');
  assert.equal(dropPlacement(20, 10, 20), 'after');
  assert.equal(dropPlacement(30, 10, 20), 'after');
});
