import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentRowView } from '../src/renderer/lib/agentDisplay.js';

test('agentRowView shows Done shimmer only for unseen idle completions', () => {
  assert.deepEqual(agentRowView({ busy: true, status: 'running' }), {
    status: 'running',
    label: 'Running',
    shimmer: false,
  });
  assert.deepEqual(agentRowView({ busy: false, status: 'idle', pokeUnseen: true }), {
    status: 'idle',
    label: 'Done',
    shimmer: true,
  });
  assert.deepEqual(agentRowView({ busy: false, status: 'idle', pokeUnseen: false }), {
    status: 'idle',
    label: 'Idle',
    shimmer: false,
  });
  assert.equal(agentRowView({ busy: false, status: 'failed', pokeUnseen: true }).label, 'Failed');
  assert.equal(agentRowView({ busy: false, status: 'stopped', pokeUnseen: true }).shimmer, false);
});
