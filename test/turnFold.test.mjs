import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatDuration } from '../src/renderer/lib/format.js';
import { buildTurnBlocks } from '../src/renderer/lib/turnFold.js';

const reasoning = (id, created = 1) => ({
  id,
  kind: 'reasoning',
  text: id,
  status: 'completed',
  created,
  finished: created + 100,
});
const tool = (id, status = 'completed') => ({
  id,
  kind: 'tool',
  name: 'bash',
  status,
  input: { command: 'ls' },
  output: 'ok',
});
const text = (id, value) => ({ id, kind: 'text', text: value });
const turn = (overrides) => ({ status: 'completed', created: 0, finished: 12000, items: [], ...overrides });

test('formatDuration formats ranges from sub-second to hours', () => {
  assert.equal(formatDuration(500), '<1s');
  assert.equal(formatDuration(3200), '3.2s');
  assert.equal(formatDuration(12000), '12s');
  assert.equal(formatDuration(75000), '1m 15s');
  assert.equal(formatDuration(3665000), '1h 1m 5s');
});

test('folds completed thoughts, tools, and commentary before the final reply', () => {
  const final = text('final', 'Done');
  const blocks = buildTurnBlocks(turn({ items: [reasoning('r1'), tool('t1'), text('note', 'Working on it'), final] }));
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].type, 'fold');
  assert.equal(blocks[0].id, 'fold:r1');
  assert.equal(blocks[0].label, 'Worked for 12s · 1 thought · 1 tool');
  assert.deepEqual(
    blocks[0].items.map((item) => item.id),
    ['r1', 't1', 'note'],
  );
  assert.equal(blocks[0].thoughts, 1);
  assert.equal(blocks[0].tools, 1);
  assert.equal(blocks[0].failed, 0);
  assert.deepEqual(blocks[1], { type: 'item', item: final });
});

test('does not fold while running, without finished, or without a final reply', () => {
  const runningItems = [reasoning('r1'), tool('t1'), text('final', 'Streaming')];
  const running = buildTurnBlocks(turn({ status: 'running', finished: undefined, items: runningItems }));
  assert.deepEqual(
    running.map((block) => block.type),
    ['item', 'item', 'item'],
  );

  const noFinished = buildTurnBlocks(turn({ finished: undefined, items: runningItems }));
  assert.deepEqual(
    noFinished.map((block) => block.type),
    ['item', 'item', 'item'],
  );

  const noReply = buildTurnBlocks(turn({ items: [reasoning('r1'), tool('t1')] }));
  assert.deepEqual(
    noReply.map((block) => block.type),
    ['item', 'item'],
  );

  const onlyReply = buildTurnBlocks(turn({ items: [text('final', 'Done')] }));
  assert.deepEqual(onlyReply, [{ type: 'item', item: text('final', 'Done') }]);
});

test('keeps stopped, failed, and interrupted turns flat', () => {
  const items = [reasoning('r1'), tool('t1'), text('final', 'Done')];
  for (const status of ['stopped', 'failed', 'interrupted']) {
    const blocks = buildTurnBlocks(turn({ status, items }));
    assert.deepEqual(
      blocks.map((block) => block.type),
      ['item', 'item', 'item'],
    );
  }
});

test('keeps anchor items visible and splits steered folds with segment durations', () => {
  const steer = { id: 's1', kind: 'steer', text: 'also do x', status: 'pending', created: 10000 };
  const blocks = buildTurnBlocks(
    turn({
      finished: 30000,
      items: [
        tool('t1'),
        steer,
        reasoning('r1'),
        { id: 'c1', kind: 'compaction', source: 'automatic', status: 'completed', created: 29000 },
        tool('t2'),
        text('final', 'Done'),
      ],
    }),
  );
  assert.deepEqual(
    blocks.map((block) => (block.type === 'fold' ? block.label : block.type + ':' + block.item.id)),
    [
      'Worked for 30s · 1 tool',
      'item:s1',
      'Continued for 19s · 1 thought',
      'item:c1',
      'Continued for 1s · 1 tool',
      'item:final',
    ],
  );
  assert.deepEqual(
    blocks.map((block) => block.type),
    ['fold', 'item', 'fold', 'item', 'fold', 'item'],
  );
});

test('counts failed tools, pluralizes, hides notices, and keeps unknown items visible', () => {
  const notice = { id: 'n1', kind: 'notice' };
  const custom = { id: 'x1', kind: 'custom', name: 'Custom' };
  const blocks = buildTurnBlocks(
    turn({
      finished: 7000,
      items: [
        notice,
        reasoning('r1'),
        reasoning('r2'),
        tool('t1'),
        tool('t2', 'failed'),
        custom,
        tool('t3'),
        text('final', 'Done'),
      ],
    }),
  );
  assert.equal(blocks[0].label, 'Worked for 7s · 2 thoughts · 2 tools · 1 failed');
  assert.equal(blocks[0].failed, 1);
  assert.equal(blocks[1].type, 'item');
  assert.equal(blocks[1].item.id, 'x1');
  assert.equal(blocks[2].type, 'fold');
  assert.equal(blocks[2].label, 'Continued · 1 tool');
  assert.equal(blocks[3].item.id, 'final');
});

test('drops the duration when the preceding anchor has no timestamp', () => {
  const form = { id: 'f1', kind: 'form', name: 'Question', status: 'completed' };
  const blocks = buildTurnBlocks(
    turn({ finished: 9000, items: [tool('t1'), form, reasoning('r1'), text('final', 'Done')] }),
  );
  assert.equal(blocks[2].label, 'Continued · 1 thought');
});

test('keeps agent poke indicators visible as boundaries in completed turns', () => {
  const poke = {
    id: 'agent-poke:1',
    kind: 'agent-poke',
    agentId: 'agent-1',
    title: 'Inspect tests',
    status: 'completed',
  };
  const final = text('final', 'Integrated the result.');
  const blocks = buildTurnBlocks(turn({ finished: 9000, items: [poke, tool('t1'), final] }));
  assert.equal(blocks[0].type, 'item');
  assert.equal(blocks[0].item.kind, 'agent-poke');
  assert.equal(blocks[1].type, 'fold');
  assert.equal(
    blocks[1].items.some((item) => item.kind === 'agent-poke'),
    false,
  );
  assert.deepEqual(blocks[2], { type: 'item', item: final });
});
