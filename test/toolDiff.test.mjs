import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffRevealLine, toolDiff } from '../src/renderer/lib/toolDiff.js';

const assertLineInvariants = (diff) => {
  for (const line of diff.lines) {
    if (line.type === 'add') {
      assert.equal(line.oldLine, null);
      assert.equal(typeof line.newLine, 'number');
    } else if (line.type === 'del') {
      assert.equal(line.newLine, null);
      assert.equal(typeof line.oldLine, 'number');
    } else if (line.type === 'hunk') {
      assert.equal(line.oldLine, null);
      assert.equal(line.newLine, null);
    }
  }
};

test('write emits every content line as an addition without a phantom trailing line', () => {
  const diff = toolDiff({
    name: 'write',
    status: 'completed',
    input: { filePath: 'note.txt', content: 'a\nb\n' },
  });
  assert.deepEqual(diff, {
    kind: 'write',
    path: 'note.txt',
    additions: 2,
    deletions: 0,
    lines: [
      { type: 'add', oldLine: null, newLine: 1, text: 'a' },
      { type: 'add', oldLine: null, newLine: 2, text: 'b' },
    ],
  });
  assertLineInvariants(diff);
});

test('edit fallback diffs old and new strings with context lines', () => {
  const diff = toolDiff({
    name: 'edit',
    status: 'completed',
    input: { filePath: 'a.txt', oldString: 'one\ntwo\nthree', newString: 'one\n2\nthree' },
  });
  assert.equal(diff.kind, 'edit');
  assert.equal(diff.path, 'a.txt');
  assert.equal(diff.additions, 1);
  assert.equal(diff.deletions, 1);
  assert.deepEqual(diff.lines, [
    { type: 'context', oldLine: 1, newLine: 1, text: 'one' },
    { type: 'del', oldLine: 2, newLine: null, text: 'two' },
    { type: 'add', oldLine: null, newLine: 2, text: '2' },
    { type: 'context', oldLine: 3, newLine: 3, text: 'three' },
  ]);
  assertLineInvariants(diff);
});

test('metadata patch wins over input and keeps absolute line numbers from hunks', () => {
  const diff = toolDiff({
    name: 'edit',
    status: 'completed',
    input: { filePath: 'src/a.js', oldString: 'unused', newString: 'unused' },
    fileChanges: [
      {
        path: 'src/a.js',
        additions: 1,
        deletions: 1,
        patch:
          'Index: src/a.js\n===================================================================\n--- src/a.js\n+++ src/a.js\n@@ -4,3 +4,3 @@\n line4\n-old\n+new\n line5\n',
      },
    ],
  });
  assert.equal(diff.path, 'src/a.js');
  assert.equal(diff.additions, 1);
  assert.equal(diff.deletions, 1);
  assert.deepEqual(diff.lines, [
    { type: 'hunk', oldLine: null, newLine: null, text: '@@ -4,3 +4,3 @@' },
    { type: 'context', oldLine: 4, newLine: 4, text: 'line4' },
    { type: 'del', oldLine: 5, newLine: null, text: 'old' },
    { type: 'add', oldLine: null, newLine: 5, text: 'new' },
    { type: 'context', oldLine: 6, newLine: 6, text: 'line5' },
  ]);
  assertLineInvariants(diff);
});

test('CRLF is normalized and metadata counts still win when the patch is unusable', () => {
  const diff = toolDiff({
    name: 'edit',
    status: 'completed',
    input: { filePath: 'a.txt', oldString: 'one\r\ntwo', newString: 'one\r\n2' },
    fileChanges: [{ path: 'a.txt', additions: 7, deletions: 3, patch: '' }],
  });
  assert.equal(diff.additions, 7);
  assert.equal(diff.deletions, 3);
  assert.deepEqual(diff.lines, [
    { type: 'context', oldLine: 1, newLine: 1, text: 'one' },
    { type: 'del', oldLine: 2, newLine: null, text: 'two' },
    { type: 'add', oldLine: null, newLine: 2, text: '2' },
  ]);
  assertLineInvariants(diff);
});

test('failed, stopped, and non edit/write tools return null', () => {
  const input = { filePath: 'a.txt', oldString: 'a', newString: 'b' };
  assert.equal(toolDiff({ name: 'edit', status: 'failed', input }), null);
  assert.equal(toolDiff({ name: 'edit', status: 'stopped', input }), null);
  assert.equal(toolDiff({ name: 'read', status: 'completed', input: { filePath: 'a.txt' } }), null);
  assert.equal(toolDiff({ name: 'bash', status: 'completed', input: { command: 'echo hi' } }), null);
  assert.equal(toolDiff({ name: 'patch', status: 'completed', input: { patchText: '*** Begin Patch' } }), null);
});

test('identical edits and empty writes return null', () => {
  assert.equal(
    toolDiff({
      name: 'edit',
      status: 'completed',
      input: { filePath: 'a.txt', oldString: 'same', newString: 'same' },
    }),
    null,
  );
  assert.equal(toolDiff({ name: 'write', status: 'completed', input: { filePath: 'a.txt', content: '' } }), null);
});

test('diffRevealLine picks the first added line number', () => {
  const diff = toolDiff({
    name: 'write',
    status: 'completed',
    input: { filePath: 'note.txt', content: 'a\nb\n' },
  });
  assert.equal(diffRevealLine(diff), 1);
});

test('diffRevealLine uses the first added line in an edit diff', () => {
  const diff = toolDiff({
    name: 'edit',
    status: 'completed',
    input: {
      filePath: 'a.txt',
      oldString: 'one\ntwo\nthree\nfour',
      newString: 'one\n2\nthree\nfour',
    },
  });
  assert.equal(diffRevealLine(diff), 2);
});

test('diffRevealLine falls back to the first numbered line for deletion-only diffs', () => {
  const diff = {
    lines: [
      { type: 'hunk', oldLine: null, newLine: null, text: '@@ -4,3 +4,2 @@' },
      { type: 'context', oldLine: 4, newLine: 7, text: 'context' },
      { type: 'del', oldLine: 5, newLine: null, text: 'removed' },
    ],
  };
  assert.equal(diffRevealLine(diff), 7);
});

test('diffRevealLine defaults to line 1 for missing or unnumbered diffs', () => {
  assert.equal(diffRevealLine(null), 1);
  assert.equal(diffRevealLine({}), 1);
  assert.equal(diffRevealLine({ lines: [] }), 1);
  assert.equal(diffRevealLine({ lines: [{ type: 'hunk', oldLine: null, newLine: null, text: '@@' }] }), 1);
  assert.equal(diffRevealLine({ lines: [{ type: 'add', oldLine: null, newLine: '2', text: 'x' }] }), 1);
});

test('oversized edit middles fall back to all deletions then all additions', () => {
  const oldLines = Array.from({ length: 250 }, (_, index) => `old-${index}`);
  const newLines = Array.from({ length: 250 }, (_, index) => `new-${index}`);
  const diff = toolDiff({
    name: 'edit',
    status: 'completed',
    input: { filePath: 'big.txt', oldString: oldLines.join('\n'), newString: newLines.join('\n') },
  });
  assert.equal(diff.additions, 250);
  assert.equal(diff.deletions, 250);
  assert.equal(diff.lines.length, 500);
  assert.ok(diff.lines.slice(0, 250).every((line) => line.type === 'del'));
  assert.ok(diff.lines.slice(250).every((line) => line.type === 'add'));
  assertLineInvariants(diff);
});
