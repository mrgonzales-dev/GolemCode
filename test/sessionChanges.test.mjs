import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  collectSessionChangeStats,
  combineSessionChangeStats,
  summarizeSessionChanges,
} from '../src/engine/chat/sessionChanges.mjs';

const turn = (id, items) => ({ id, status: 'completed', items });

test('summarizeSessionChanges merges root and agent paths, normalizes paths, and sums churn', () => {
  const root = {
    id: 'root',
    turns: [
      turn('rt1', [
        {
          id: 'tool-1',
          kind: 'tool',
          name: 'edit',
          status: 'completed',
          fileChanges: [{ path: 'src/app.js', additions: 2, deletions: 1 }],
        },
      ]),
      turn('rt2', [
        {
          id: 'tool-2',
          kind: 'tool',
          name: 'edit',
          status: 'completed',
          fileChanges: [{ path: './src/app.js', additions: 1, deletions: 1 }],
        },
      ]),
    ],
  };
  const agent = {
    id: 'agent',
    turns: [
      turn('at1', [
        {
          id: 'tool-3',
          kind: 'tool',
          name: 'write',
          status: 'completed',
          fileChanges: [{ path: '.\\src\\app.js', additions: 3, deletions: 2 }],
        },
      ]),
    ],
  };
  assert.deepEqual(summarizeSessionChanges([root, agent]), { files: 1, additions: 6, deletions: 4 });
});

test('completed tools only are counted and invalid counts sanitize to zero', () => {
  const record = {
    id: 'root',
    turns: [
      turn('t1', [
        { id: 'failed', kind: 'tool', name: 'edit', status: 'failed', fileChanges: [{ path: 'a.js', additions: 9 }] },
        { id: 'stopped', kind: 'tool', name: 'edit', status: 'stopped', fileChanges: [{ path: 'b.js', additions: 9 }] },
        { id: 'running', kind: 'tool', name: 'edit', status: 'running', fileChanges: [{ path: 'c.js', additions: 9 }] },
        { id: 'text', kind: 'text', text: 'not a tool' },
        {
          id: 'bad',
          kind: 'tool',
          name: 'write',
          status: 'completed',
          fileChanges: [{ path: 'd.js', additions: -2, deletions: 1.5 }],
        },
      ]),
    ],
  };
  assert.deepEqual(summarizeSessionChanges([record]), { files: 1, additions: 0, deletions: 0 });
});

test('metadata patch without counts derives stats and pathless entries count separately', () => {
  const record = {
    id: 'root',
    turns: [
      turn('t1', [
        {
          id: 'tool-1',
          kind: 'tool',
          name: 'edit',
          status: 'completed',
          fileChanges: [{ patch: '@@ -1 +1 @@\n-old\n+new\n' }],
        },
        {
          id: 'tool-2',
          kind: 'tool',
          name: 'edit',
          status: 'completed',
          fileChanges: [{ path: 'src/counts.js', additions: 5, deletions: 2 }],
        },
      ]),
    ],
  };
  assert.deepEqual(summarizeSessionChanges([record]), { files: 2, additions: 6, deletions: 3 });
  const another = {
    id: 'other',
    turns: [
      turn('t2', [
        {
          id: 'tool-3',
          kind: 'tool',
          name: 'edit',
          status: 'completed',
          fileChanges: [{ patch: '@@ -1 +1 @@\n-a\n+b\n' }],
        },
      ]),
    ],
  };
  assert.deepEqual(summarizeSessionChanges([record, another]), { files: 3, additions: 7, deletions: 4 });
});

test('edit/write items without metadata fall back to toolDiff once and ignore no-ops', () => {
  const record = {
    id: 'root',
    turns: [
      turn('t1', [
        {
          id: 'edit',
          kind: 'tool',
          name: 'edit',
          status: 'completed',
          input: { filePath: 'src/a.js', oldString: 'one\ntwo', newString: 'one\n2' },
        },
        {
          id: 'write',
          kind: 'tool',
          name: 'write',
          status: 'completed',
          input: { filePath: 'src/new.js', content: 'a\nb\n' },
        },
        {
          id: 'noop',
          kind: 'tool',
          name: 'edit',
          status: 'completed',
          input: { filePath: 'src/noop.js', oldString: 'same', newString: 'same' },
        },
      ]),
    ],
  };
  assert.deepEqual(summarizeSessionChanges([record]), { files: 2, additions: 3, deletions: 1 });
});

test('collect and combine helpers expose internal path sets and merge explicitly', () => {
  const left = collectSessionChangeStats({
    id: 'left',
    turns: [
      turn('t1', [
        { id: 'a', kind: 'tool', status: 'completed', fileChanges: [{ path: 'a.js', additions: 2, deletions: 1 }] },
      ]),
    ],
  });
  const right = collectSessionChangeStats({
    id: 'right',
    turns: [
      turn('t2', [
        { id: 'b', kind: 'tool', status: 'completed', fileChanges: [{ path: './a.js', additions: 1, deletions: 1 }] },
        { id: 'c', kind: 'tool', status: 'completed', fileChanges: [{ path: 'b.js', additions: 4, deletions: 0 }] },
      ]),
    ],
  });
  assert.deepEqual([...left.paths], ['a.js']);
  assert.deepEqual(combineSessionChangeStats([left, right]), { files: 2, additions: 7, deletions: 2 });
  assert.deepEqual(combineSessionChangeStats(null), { files: 0, additions: 0, deletions: 0 });
});
