import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentPokeNoteText, agentRowView } from '../src/renderer/lib/agentDisplay.js';

test('agentRowView shows Done shimmer only for unseen idle completions', () => {
  assert.deepEqual(agentRowView({ busy: true, status: 'running' }), {
    status: 'running',
    label: 'Working',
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

test('agentPokeNoteText returns only a trimmed non-empty markdown summary', () => {
  assert.equal(
    agentPokeNoteText({ kind: 'agent-poke', summary: '\n **What it did:** fixed tests \n' }),
    '**What it did:** fixed tests',
  );
  assert.equal(agentPokeNoteText({ kind: 'agent-poke', summary: '' }), '');
  assert.equal(agentPokeNoteText({ kind: 'agent-poke', summary: '   ' }), '');
  assert.equal(agentPokeNoteText({ kind: 'agent-poke', summary: null }), '');
  assert.equal(agentPokeNoteText({ kind: 'agent-poke', title: 'Old agent', agentId: 'old' }), '');
  assert.equal(agentPokeNoteText(null), '');
});
