import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLevelHistory, formatModelSize, voiceUiState } from '../src/renderer/lib/voiceUi.js';

const ready = {
  enabled: true,
  modelId: 'm',
  models: [{ id: 'm', installed: true }],
  download: null,
  transcribing: false,
  error: null,
};

test('voiceUiState drives the composer mic button', () => {
  assert.deepEqual(voiceUiState({ phase: 'idle', status: ready }), {
    mode: 'idle',
    label: 'Start dictation',
    clickAction: 'start',
    disabled: false,
  });
  assert.equal(voiceUiState({ phase: 'recording', status: ready }).clickAction, 'stop');
  assert.equal(voiceUiState({ phase: 'starting', status: ready }).disabled, true);
  assert.equal(voiceUiState({ phase: 'transcribing', status: ready }).mode, 'transcribing');
  assert.equal(voiceUiState({ phase: 'error', status: ready }).clickAction, 'start');
});

test('voiceUiState points to settings when disabled or model is missing', () => {
  const off = voiceUiState({ phase: 'idle', status: { ...ready, enabled: false } });
  assert.equal(off.mode, 'settings');
  assert.equal(off.clickAction, 'open-settings');
  assert.match(off.label, /Settings → Voice/);
  const missing = voiceUiState({
    phase: 'idle',
    status: { ...ready, models: [{ id: 'm', installed: false }] },
  });
  assert.equal(missing.clickAction, 'open-settings');
  assert.match(missing.label, /Download/);
  assert.equal(voiceUiState({ phase: 'idle', status: null }).mode, 'settings');
});

test('level history shifts, clamps, and notifies subscribers', () => {
  const meter = createLevelHistory(3);
  let calls = 0;
  const off = meter.subscribe(() => calls++);
  meter.push(0.25);
  meter.push(2);
  meter.push(-1);
  assert.deepEqual(Array.from(meter.history), [0.25, 1, 0]);
  assert.equal(calls, 3);
  off();
  meter.push(0.5);
  assert.equal(calls, 3);
  assert.deepEqual(Array.from(meter.history), [1, 0, 0.5]);
});

test('formatModelSize prints MB and GB', () => {
  // T3 rounds to the nearest MiB (Math.round(bytes / 1024 / 1024)).
  assert.equal(formatModelSize(731357568), '697 MB');
  assert.equal(formatModelSize(218447648), '208 MB');
  assert.equal(formatModelSize(2 * 1024 ** 3), '2.0 GB');
});
