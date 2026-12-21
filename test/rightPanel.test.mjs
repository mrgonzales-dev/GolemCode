import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RIGHT_PANEL_OPEN_KEY, parseRightPanelOpen } from '../src/renderer/lib/rightPanel.js';

test('right panel preference key is stable', () => {
  assert.equal(RIGHT_PANEL_OPEN_KEY, 'golemcode:right-panel-open');
});

test('parseRightPanelOpen defaults closed and accepts only explicit true', () => {
  assert.equal(parseRightPanelOpen(true), true);
  assert.equal(parseRightPanelOpen('true'), true);
  assert.equal(parseRightPanelOpen(false), false);
  assert.equal(parseRightPanelOpen('false'), false);
  assert.equal(parseRightPanelOpen(null), false);
  assert.equal(parseRightPanelOpen(undefined), false);
  assert.equal(parseRightPanelOpen('yes'), false);
  assert.equal(parseRightPanelOpen(1), false);
});
