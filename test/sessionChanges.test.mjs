import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  collectRecordChangeDetails,
  collectSessionChangeStats,
  combineSessionChangeStats,
  summarizeNodeChanges,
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

test('summarizeNodeChanges groups root and agent edits and matches summary counts', () => {
  const root = {
    id: 'root',
    turns: [
      turn('rt1', [
        {
          id: 'tool-1',
          kind: 'tool',
          name: 'edit',
          status: 'completed',
          fileChanges: [
            {
              path: 'src/app.js',
              additions: 2,
              deletions: 1,
              patch: '@@ -1 +1 @@\n-old\n+new\n',
            },
          ],
        },
      ]),
    ],
  };
  const agent = {
    id: 'agent',
    turns: [
      turn('at1', [
        {
          id: 'tool-2',
          kind: 'tool',
          name: 'write',
          status: 'completed',
          fileChanges: [
            { path: '.\\src\\app.js', additions: 3, deletions: 2, patch: '@@ -1 +1 @@\n-b\n+c\n' },
            { path: 'agent-only.js', additions: 1, deletions: 1 },
          ],
        },
        {
          id: 'tool-failed',
          kind: 'tool',
          name: 'edit',
          status: 'failed',
          fileChanges: [{ path: 'ignored.js', additions: 9, deletions: 9 }],
        },
      ]),
    ],
  };
  const details = summarizeNodeChanges([
    { id: 'root', title: 'Main thread', kind: 'thread', record: root },
    { id: 'agent', title: 'Inspect tests', kind: 'agent', record: agent },
  ]);
  assert.deepEqual(details.totals, { files: 2, additions: 6, deletions: 4 });
  assert.deepEqual(
    details.files.map((file) => [file.key, file.additions, file.deletions]),
    [
      ['agent-only.js', 1, 1],
      ['src/app.js', 5, 3],
    ],
  );
  const shared = details.files[1];
  assert.deepEqual(
    shared.changes.map((change) => [change.sourceKind, change.sourceTitle, change.toolName]),
    [
      ['thread', 'Main thread', 'edit'],
      ['agent', 'Inspect tests', 'write'],
    ],
  );
  assert.deepEqual(
    shared.changes[0].lines.map((line) => line.type),
    ['hunk', 'del', 'add'],
  );
  assert.equal(shared.changes[0].lines[2].text, 'new');
  assert.deepEqual(
    shared.changes[1].lines.map((line) => line.type),
    ['hunk', 'del', 'add'],
  );
  assert.equal(shared.changes[1].lines[2].text, 'c');
  assert.equal(shared.changes[1].pathKey, 'src/app.js');
  assert.equal(shared.changes[1].id, 'agent:at1:tool-2:0');
});

test('collectRecordChangeDetails handles fallback diffs, counts-only, and pathless entries', () => {
  const record = {
    id: 'root',
    turns: [
      turn('t1', [
        {
          id: 'legacy-edit',
          kind: 'tool',
          name: 'edit',
          status: 'completed',
          input: { filePath: 'src/legacy.js', oldString: 'one\ntwo', newString: 'one\n2' },
        },
        {
          id: 'counts',
          kind: 'tool',
          name: 'bash',
          status: 'completed',
          fileChanges: [{ path: 'a.js', additions: 4, deletions: 0 }],
        },
        {
          id: 'patchless',
          kind: 'tool',
          name: 'edit',
          status: 'completed',
          fileChanges: [{ patch: '@@ -1 +1 @@\n-a\n+b\n' }],
        },
        {
          id: 'other-pathless',
          kind: 'tool',
          name: 'edit',
          status: 'completed',
          fileChanges: [{ patch: '@@ -1 +1 @@\n-x\n+y\n' }],
        },
      ]),
    ],
  };
  const details = summarizeNodeChanges([{ id: 'root', title: 'Main thread', kind: 'thread', record }]);
  assert.deepEqual(details.totals, { files: 4, additions: 7, deletions: 3 });
  assert.deepEqual(
    details.files.map((file) => file.key),
    ['a.js', 'pathless:root:t1:other-pathless:0', 'pathless:root:t1:patchless:0', 'src/legacy.js'],
  );
  const legacy = details.files.find((file) => file.key === 'src/legacy.js');
  assert.deepEqual(
    legacy.changes[0].lines.map((line) => [line.type, line.text]),
    [
      ['context', 'one'],
      ['del', 'two'],
      ['add', '2'],
    ],
  );
  const counts = details.files.find((file) => file.key === 'a.js');
  assert.equal(counts.changes[0].lines, null);
  assert.equal(counts.changes[0].additions, 4);
});

test('node change details are empty for missing input and source titles fall back by kind', () => {
  assert.deepEqual(summarizeNodeChanges(), {
    files: [],
    totals: { files: 0, additions: 0, deletions: 0 },
  });
  const record = {
    id: 'record',
    turns: [
      turn('t1', [
        { id: 'i', kind: 'tool', name: 'edit', status: 'completed', fileChanges: [{ path: 'x.js', additions: 1 }] },
      ]),
    ],
  };
  assert.equal(collectRecordChangeDetails(record, { id: 'a', kind: 'agent', record })[0].sourceTitle, 'Agent');
  assert.equal(collectRecordChangeDetails(record, { id: 'r', kind: 'thread', record })[0].sourceTitle, 'Main thread');
});
