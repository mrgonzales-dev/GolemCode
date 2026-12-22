import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mapCodexNotification, mapCodexTurnCompleted } from '../src/engine/providers/codex/events.mjs';

const context = { threadId: 'chat-1', nativeThreadId: 'codex-thread-1' };

test('maps agent and plan deltas/completed messages into neutral text events', () => {
  assert.deepEqual(
    mapCodexNotification(
      'item/agentMessage/delta',
      { threadId: 'codex-thread-1', itemId: 'msg-1', delta: 'Hel', emittedAtMs: 1100 },
      context,
    ),
    [{ type: 'text.delta', threadId: 'chat-1', created: 1100, textId: 'msg-1', delta: 'Hel' }],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/plan/delta',
      { threadId: 'codex-thread-1', itemId: 'plan-1', delta: 'Step', emittedAtMs: 1110 },
      context,
    ),
    [{ type: 'text.delta', threadId: 'chat-1', created: 1110, textId: 'plan-1', delta: 'Step' }],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/completed',
      { threadId: 'codex-thread-1', item: { type: 'agentMessage', id: 'msg-1', text: 'Hello' }, completedAtMs: 1200 },
      context,
    ),
    [{ type: 'text.completed', threadId: 'chat-1', created: 1200, textId: 'msg-1', text: 'Hello' }],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/completed',
      { threadId: 'codex-thread-1', item: { type: 'plan', id: 'plan-1', text: 'Plan body' } },
      context,
    ),
    [{ type: 'text.completed', threadId: 'chat-1', textId: 'plan-1', text: 'Plan body' }],
  );
  assert.deepEqual(
    mapCodexNotification('item/agentMessage/delta', { threadId: 'codex-thread-1', itemId: 'm', delta: '' }, context),
    [],
  );
  assert.deepEqual(mapCodexNotification('item/unknown', { threadId: 'codex-thread-1' }, context), []);
});

test('maps reasoning deltas and completed summaries/content', () => {
  assert.deepEqual(
    mapCodexNotification(
      'item/reasoning/summaryTextDelta',
      { threadId: 'codex-thread-1', itemId: 'rs-1', delta: 'think ', emittedAtMs: 1300 },
      context,
    ),
    [{ type: 'reasoning.delta', threadId: 'chat-1', created: 1300, reasoningId: 'rs-1', delta: 'think ' }],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/reasoning/textDelta',
      { threadId: 'codex-thread-1', itemId: 'rs-1', delta: 'more' },
      context,
    ),
    [{ type: 'reasoning.delta', threadId: 'chat-1', reasoningId: 'rs-1', delta: 'more' }],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/completed',
      {
        threadId: 'codex-thread-1',
        item: { type: 'reasoning', id: 'rs-1', summary: ['first', 'second'], content: ['detail'] },
        completedAtMs: 1400,
      },
      context,
    ),
    [
      {
        type: 'reasoning.completed',
        threadId: 'chat-1',
        created: 1400,
        reasoningId: 'rs-1',
        text: 'first\nsecond\ndetail',
      },
    ],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/completed',
      { threadId: 'codex-thread-1', item: { type: 'reasoning', id: 'rs-2', summary: [], content: [] } },
      context,
    ),
    [{ type: 'reasoning.completed', threadId: 'chat-1', reasoningId: 'rs-2', text: '' }],
  );
  assert.deepEqual(
    mapCodexNotification('item/reasoning/textDelta', { threadId: 'codex-thread-1', itemId: 'rs', delta: '' }, context),
    [],
  );
});

test('maps context compaction notifications with manual/auto reason and inputId', () => {
  assert.deepEqual(
    mapCodexNotification(
      'item/started',
      { threadId: 'codex-thread-1', item: { type: 'contextCompaction', id: 'c1' }, startedAtMs: 1500 },
      { ...context, compaction: { inputId: 'in-1' } },
    ),
    [{ type: 'compaction.started', threadId: 'chat-1', created: 1500, reason: 'manual', inputId: 'in-1' }],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/completed',
      { threadId: 'codex-thread-1', item: { type: 'contextCompaction', id: 'c1' }, completedAtMs: 1600 },
      context,
    ),
    [{ type: 'compaction.completed', threadId: 'chat-1', created: 1600, reason: 'auto' }],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/started',
      { threadId: 'codex-thread-1', item: { type: 'agentMessage', id: 'a', text: 'x' } },
      context,
    ),
    [],
  );
});

test('maps terminal turn states and bounds failure messages', () => {
  assert.deepEqual(mapCodexTurnCompleted({ id: 't1', status: 'completed' }, { threadId: 'chat-1' }), {
    type: 'turn.completed',
    threadId: 'chat-1',
    status: 'completed',
  });
  assert.deepEqual(
    mapCodexTurnCompleted({ id: 't2', status: 'failed', error: { message: 'boom' } }, { threadId: 'chat-1' }),
    {
      type: 'turn.completed',
      threadId: 'chat-1',
      status: 'failed',
      error: { message: 'boom' },
    },
  );
  assert.deepEqual(mapCodexTurnCompleted({ id: 't3', status: 'failed', error: null }, { threadId: 'chat-1' }), {
    type: 'turn.completed',
    threadId: 'chat-1',
    status: 'failed',
    error: { message: 'The provider could not complete this turn.' },
  });
  const long = mapCodexTurnCompleted(
    { id: 't4', status: 'failed', error: { message: 'x'.repeat(3000) } },
    { threadId: 'chat-1' },
  );
  assert.equal(long.error.message.length, 1500);
  assert.deepEqual(mapCodexTurnCompleted({ id: 't5', status: 'interrupted' }, { threadId: 'chat-1' }), {
    type: 'turn.completed',
    threadId: 'chat-1',
    status: 'stopped',
  });
  assert.equal(mapCodexTurnCompleted({ id: 't6', status: 'inProgress' }, { threadId: 'chat-1' }), null);
});
