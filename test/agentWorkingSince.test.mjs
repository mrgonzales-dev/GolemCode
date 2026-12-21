import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentWorkingSince } from '../src/engine/chat/agents.mjs';

test('agentWorkingSince reports the active start time and stays null when idle', () => {
  const idleChat = { runs: new Map(), resumePendingFor: () => false };
  assert.equal(agentWorkingSince(idleChat, { id: 'a', turns: [], updated: 50 }), null);

  const runningChat = {
    runs: new Map([['a', { turn: { created: 1234 } }]]),
    resumePendingFor: () => false,
  };
  assert.equal(agentWorkingSince(runningChat, { id: 'a', turns: [], updated: 50 }), 1234);

  const resumingChat = { runs: new Map(), resumePendingFor: () => true };
  assert.equal(agentWorkingSince(resumingChat, { id: 'a', turns: [{ created: 900 }], updated: 50 }), 900);

  const legacyChat = { runs: new Map(), resumePendingFor: () => false };
  assert.equal(
    agentWorkingSince(legacyChat, { id: 'a', turns: [{ status: 'running', created: 777 }], updated: 50 }),
    777,
  );
});
