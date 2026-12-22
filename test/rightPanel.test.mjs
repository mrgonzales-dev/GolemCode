import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RIGHT_PANEL_OPEN_KEY, parseRightPanelOpen, threadDetailsToggleState } from '../src/renderer/lib/rightPanel.js';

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

test('threadDetailsToggleState is enabled in chat view', () => {
  assert.deepEqual(threadDetailsToggleState({ rightPanelOpen: false, workspaceMode: false }), {
    pressed: false,
    disabled: false,
  });
  assert.deepEqual(threadDetailsToggleState({ rightPanelOpen: true, workspaceMode: false }), {
    pressed: true,
    disabled: false,
  });
});

test('threadDetailsToggleState is inactive and disabled in workspace view', () => {
  assert.deepEqual(threadDetailsToggleState({ rightPanelOpen: true, workspaceMode: true }), {
    pressed: false,
    disabled: true,
  });
  assert.deepEqual(threadDetailsToggleState({ rightPanelOpen: false, workspaceMode: true }), {
    pressed: false,
    disabled: true,
  });
});

test('threadDetailsToggleState is inactive and disabled in code viewer mode', () => {
  assert.deepEqual(threadDetailsToggleState({ rightPanelOpen: true, workspaceMode: false, editorOpen: true }), {
    pressed: false,
    disabled: true,
  });
  assert.deepEqual(threadDetailsToggleState({ rightPanelOpen: false, workspaceMode: false, editorOpen: true }), {
    pressed: false,
    disabled: true,
  });
});
