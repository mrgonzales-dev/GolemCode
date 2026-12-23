import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  RIGHT_PANEL_OPEN_BY_THREAD_KEY,
  RIGHT_PANEL_OPEN_KEY,
  parseRightPanelOpen,
  parseRightPanelOpenByThread,
  seedLegacyRightPanelOpen,
  setThreadRightPanelOpen,
  threadDetailsToggleState,
  toggleThreadRightPanel,
} from '../src/renderer/lib/rightPanel.js';

test('right panel preference key is stable', () => {
  assert.equal(RIGHT_PANEL_OPEN_KEY, 'golemcode:right-panel-open');
  assert.equal(RIGHT_PANEL_OPEN_BY_THREAD_KEY, 'golemcode:right-panel-open-by-thread');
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

test('parseRightPanelOpenByThread keeps only valid open thread ids', () => {
  assert.deepEqual(parseRightPanelOpenByThread('{"a":true,"b":false,"":true,"c":"true","d":1}'), {
    a: true,
    c: true,
  });
  assert.deepEqual(parseRightPanelOpenByThread('not json'), {});
  assert.deepEqual(parseRightPanelOpenByThread([]), {});
  assert.deepEqual(parseRightPanelOpenByThread(null), {});
  assert.deepEqual(parseRightPanelOpenByThread({ one: true }), { one: true });
});

test('per-thread open setters change only the target thread', () => {
  const openA = setThreadRightPanelOpen({}, 'a', true);
  assert.deepEqual(openA, { a: true });
  assert.equal(setThreadRightPanelOpen(openA, 'a', true), openA);

  const openAB = setThreadRightPanelOpen(openA, 'b', true);
  assert.deepEqual(openAB, { a: true, b: true });

  const closedB = setThreadRightPanelOpen(openAB, 'b', false);
  assert.deepEqual(closedB, { a: true });
  assert.equal(setThreadRightPanelOpen(closedB, 'missing', false), closedB);
  assert.equal(setThreadRightPanelOpen(closedB, '', true), closedB);
});

test('toggleThreadRightPanel flips only the target thread', () => {
  const openA = toggleThreadRightPanel({}, 'a');
  assert.deepEqual(openA, { a: true });
  const openAB = toggleThreadRightPanel(openA, 'b');
  assert.deepEqual(openAB, { a: true, b: true });
  assert.deepEqual(toggleThreadRightPanel(openAB, 'a'), { b: true });
  assert.equal(toggleThreadRightPanel(openAB, null), openAB);
});

test('legacy open preference seeds only the active thread', () => {
  assert.deepEqual(seedLegacyRightPanelOpen({}, 'a', 'true'), { a: true });
  assert.deepEqual(seedLegacyRightPanelOpen({ b: true }, 'a', true), { a: true, b: true });
  assert.deepEqual(seedLegacyRightPanelOpen({ a: true }, 'a', 'true'), { a: true });
  const existing = { b: true };
  assert.equal(seedLegacyRightPanelOpen(existing, 'a', 'false'), existing);
  assert.equal(seedLegacyRightPanelOpen(existing, null, 'true'), existing);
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
