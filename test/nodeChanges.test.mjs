import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nodeChangesView } from '../src/renderer/lib/nodeChanges.js';

test('nodeChangesView maps titles, summaries, files, and change labels', () => {
  const view = nodeChangesView({
    title: ' Fix parser ',
    totals: { files: 1, additions: 5, deletions: 3 },
    files: [
      {
        key: 'src/app.js',
        path: 'src/app.js',
        additions: 5,
        deletions: 3,
        changes: [
          {
            id: 'c1',
            sourceKind: 'thread',
            sourceTitle: '',
            toolName: 'edit',
            additions: 2,
            deletions: 1,
            lines: [
              { type: 'hunk', oldLine: null, newLine: null, text: '@@ -1 +1 @@' },
              { type: 'del', oldLine: 1, newLine: null, text: 'old' },
              { type: 'add', oldLine: null, newLine: 1, text: 'new' },
            ],
          },
          {
            id: 'c2',
            sourceKind: 'agent',
            sourceTitle: 'Inspect tests',
            toolName: 'write',
            additions: 3,
            deletions: 2,
            lines: null,
          },
        ],
      },
    ],
  });
  assert.equal(view.title, 'Fix parser');
  assert.equal(view.summary.filesLabel, '1 file changed');
  assert.equal(view.summary.additionsLabel, '+5');
  assert.equal(view.files[0].displayPath, 'src/app.js');
  assert.equal(view.files[0].changes[0].sourceTitle, 'Main thread');
  assert.equal(view.files[0].changes[0].hasDiff, true);
  assert.deepEqual(
    view.files[0].changes[0].lines.map((line) => line.type),
    ['hunk', 'del', 'add'],
  );
  assert.equal(view.files[0].changes[1].sourceTitle, 'Inspect tests');
  assert.equal(view.files[0].changes[1].hasDiff, false);
  assert.deepEqual(view.files[0].changes[1].lines, []);
});

test('nodeChangesView sanitizes malformed payloads and formats pathless and empty states', () => {
  const view = nodeChangesView({
    files: [
      {
        key: 'pathless:r:t:i:0',
        path: '',
        additions: -1,
        deletions: 2.5,
        changes: [
          {
            id: 'c',
            sourceKind: 'agent',
            sourceTitle: ' ',
            toolName: '',
            additions: 2,
            deletions: 1,
            lines: [
              { type: 'bogus', text: 'drop' },
              { type: 'context', oldLine: 1, newLine: 1, text: 'keep' },
            ],
          },
          null,
        ],
      },
      null,
      { key: 'bad', changes: 'not-array' },
    ],
  });
  assert.equal(view.title, 'Untitled thread');
  assert.equal(view.files.length, 1);
  assert.equal(view.files[0].displayPath, 'Unnamed patch');
  assert.equal(view.files[0].additions, 0);
  assert.equal(view.files[0].changes.length, 1);
  assert.equal(view.files[0].changes[0].sourceTitle, 'Agent');
  assert.equal(view.files[0].changes[0].toolName, 'tool');
  assert.equal(view.files[0].changes[0].additionsLabel, '+2');
  assert.equal(view.files[0].changes[0].hasDiff, true);
  assert.deepEqual(
    view.files[0].changes[0].lines.map((line) => line.text),
    ['keep'],
  );
  const empty = nodeChangesView();
  assert.equal(empty.summary.empty, true);
  assert.deepEqual(empty.files, []);
});
