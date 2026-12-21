import assert from 'node:assert/strict';
import test from 'node:test';
import { nextZoomLevel, zoomAction } from '../src/main/zoom.mjs';

const key = (overrides) => ({
  type: 'keyDown',
  control: true,
  meta: false,
  alt: false,
  shift: false,
  isComposing: false,
  key: '',
  code: '',
  ...overrides,
});

test('zoomAction matches zoom in, zoom out, and reset shortcuts', () => {
  assert.equal(zoomAction(key({ key: '+', code: 'Equal', shift: true })), 'in');
  assert.equal(zoomAction(key({ key: '=', code: 'Equal' })), 'in');
  assert.equal(zoomAction(key({ key: 'Add', code: 'NumpadAdd' })), 'in');
  assert.equal(zoomAction(key({ key: '-', code: 'Minus' })), 'out');
  assert.equal(zoomAction(key({ key: '_', code: 'Minus', shift: true })), 'out');
  assert.equal(zoomAction(key({ key: 'Subtract', code: 'NumpadSubtract' })), 'out');
  assert.equal(zoomAction(key({ key: '0', code: 'Digit0' })), 'reset');
  assert.equal(zoomAction(key({ key: 'Insert', code: 'Numpad0' })), 'reset');
  assert.equal(zoomAction(key({ key: '+', code: 'Equal', control: false, meta: true })), 'in');
});

test('zoomAction ignores unmodified keys, key repeats without modifiers, and composition', () => {
  assert.equal(zoomAction(key({ key: '+', code: 'Equal', control: false })), null);
  assert.equal(zoomAction(key({ key: 'a', code: 'KeyA' })), null);
  assert.equal(zoomAction(key({ key: '+', code: 'Equal', type: 'keyUp' })), null);
  assert.equal(zoomAction(key({ key: '+', code: 'Equal', alt: true })), null);
  assert.equal(zoomAction(key({ key: '+', code: 'Equal', isComposing: true })), null);
  assert.equal(zoomAction(null), null);
});

test('nextZoomLevel steps, clamps, and resets', () => {
  assert.equal(nextZoomLevel(0, 'in'), 0.5);
  assert.equal(nextZoomLevel(0, 'out'), -0.5);
  assert.equal(nextZoomLevel(4, 'in'), 4);
  assert.equal(nextZoomLevel(-3, 'out'), -3);
  assert.equal(nextZoomLevel(2.5, 'reset'), 0);
  assert.equal(nextZoomLevel(1, 'unknown'), 1);
});
