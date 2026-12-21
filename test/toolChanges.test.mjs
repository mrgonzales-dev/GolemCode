import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_FILE_CHANGES, MAX_PATCH_CHARS, extractToolFileChanges } from '../src/engine/chat/toolChanges.mjs';

test('extracts normalized file changes from OpenCode metadata', () => {
  const patch = '@@ -1 +1 @@\n-a\n+b\n';
  const changes = extractToolFileChanges({
    files: [{ file: 'sample.txt', status: 'modified', additions: 1, deletions: 1, patch }],
  });
  assert.deepEqual(changes, [{ path: 'sample.txt', status: 'modified', additions: 1, deletions: 1, patch }]);
});

test('tolerates filePath and missing optional fields', () => {
  assert.deepEqual(extractToolFileChanges({ files: [{ filePath: '/repo/a.js' }] }), [{ path: '/repo/a.js' }]);
});

test('ignores invalid counts and non-string patches', () => {
  assert.deepEqual(
    extractToolFileChanges({
      files: [{ file: 'a.js', additions: -1, deletions: 1.5, patch: 42 }],
    }),
    [{ path: 'a.js' }],
  );
});

test('caps file count and patch length', () => {
  const files = Array.from({ length: MAX_FILE_CHANGES + 5 }, (_, index) => ({
    file: `f${index}.js`,
    patch: 'x'.repeat(MAX_PATCH_CHARS + 50),
  }));
  const changes = extractToolFileChanges({ files });
  assert.equal(changes.length, MAX_FILE_CHANGES);
  assert.equal(changes[0].patch.length, MAX_PATCH_CHARS);
  assert.equal(changes[0].path, 'f0.js');
});

test('falls back to top-level diff or patch and rejects empty metadata', () => {
  assert.deepEqual(extractToolFileChanges({ files: [], diff: 'a'.repeat(MAX_PATCH_CHARS + 1) }), [
    { patch: 'a'.repeat(MAX_PATCH_CHARS) },
  ]);
  assert.deepEqual(extractToolFileChanges({ patch: '@@ -1 +1 @@\n-a\n+b\n' }), [{ patch: '@@ -1 +1 @@\n-a\n+b\n' }]);
  assert.deepEqual(extractToolFileChanges(null), []);
  assert.deepEqual(extractToolFileChanges({}), []);
  assert.deepEqual(extractToolFileChanges('nope'), []);
});
