import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aboutInfoLines } from '../src/renderer/lib/aboutInfo.js';

test('aboutInfoLines formats versions and offline providers', () => {
  assert.deepEqual(
    aboutInfoLines({
      appVersion: '0.1.0',
      electronVersion: '45.8.2',
      opencodeVersion: '1.2.3',
      codexVersion: '0.179.0',
    }),
    [
      { label: 'GolemCode', value: '0.1.0' },
      { label: 'Electron', value: '45.8.2' },
      { label: 'OpenCode', value: '1.2.3' },
      { label: 'Codex', value: '0.179.0' },
    ],
  );
  assert.deepEqual(aboutInfoLines({ appVersion: '0.1.0', electronVersion: '45.8.2', opencodeVersion: null }), [
    { label: 'GolemCode', value: '0.1.0' },
    { label: 'Electron', value: '45.8.2' },
    { label: 'OpenCode', value: 'Not connected' },
    { label: 'Codex', value: 'Not connected' },
  ]);
});

test('aboutInfoLines tolerates missing fields', () => {
  assert.deepEqual(aboutInfoLines(null), [
    { label: 'GolemCode', value: 'Unknown' },
    { label: 'Electron', value: 'Unknown' },
    { label: 'OpenCode', value: 'Not connected' },
    { label: 'Codex', value: 'Not connected' },
  ]);
  assert.deepEqual(aboutInfoLines({ appVersion: '', electronVersion: '  ' }), [
    { label: 'GolemCode', value: 'Unknown' },
    { label: 'Electron', value: 'Unknown' },
    { label: 'OpenCode', value: 'Not connected' },
    { label: 'Codex', value: 'Not connected' },
  ]);
});
