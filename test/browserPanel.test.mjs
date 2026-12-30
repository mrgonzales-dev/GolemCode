import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  browserPanelVisible,
  browserToggleState,
  resizeBrowserWidth,
} from '../src/renderer/lib/browserPanel.js';

test('browserToggleState reflects open state and disables with editor', () => {
  assert.deepEqual(browserToggleState(), { pressed: false, disabled: false });
  assert.deepEqual(browserToggleState({ browserOpen: true }), { pressed: true, disabled: false });
  assert.deepEqual(browserToggleState({ browserOpen: true, editorOpen: true }), {
    pressed: false,
    disabled: true,
  });
  assert.deepEqual(browserToggleState({ browserOpen: false, editorOpen: true }), {
    pressed: false,
    disabled: true,
  });
});

test('browserPanelVisible requires open and no editor', () => {
  assert.equal(browserPanelVisible({}), false);
  assert.equal(browserPanelVisible({ browserOpen: true }), true);
  assert.equal(browserPanelVisible({ browserOpen: true, editorOpen: true }), false);
  assert.equal(browserPanelVisible({ browserOpen: false, editorOpen: false }), false);
});

test('resizeBrowserWidth widens when dragging left edge left and clamps', () => {
  assert.equal(resizeBrowserWidth({ startWidth: 420, startX: 500, currentX: 450 }), 470);
  assert.equal(resizeBrowserWidth({ startWidth: 420, startX: 500, currentX: 300 }), 620);
  assert.equal(resizeBrowserWidth({ startWidth: 420, startX: 500, currentX: 900 }), 300);
  assert.equal(resizeBrowserWidth({ startWidth: 620, startX: 500, currentX: 0 }), 640);
  assert.equal(resizeBrowserWidth({ startWidth: 420, startX: 500, currentX: 'x' }), 420);
});
