import assert from 'node:assert/strict';
import { test } from 'node:test';
import { workspaceChangesButtonLabel, workspaceChangesView } from '../src/renderer/lib/workspaceChanges.js';

test('workspaceChangesView shows empty change state', () => {
  assert.deepEqual(workspaceChangesView({ files: 0, additions: 0, deletions: 0 }), {
    empty: true,
    filesLabel: 'No file changes',
    additionsLabel: '',
    deletionsLabel: '',
    ariaLabel: 'No file changes',
  });
  assert.equal(workspaceChangesView().empty, true);
});

test('workspaceChangesView formats file count and diff totals', () => {
  assert.deepEqual(workspaceChangesView({ files: 1, additions: 3, deletions: 0 }), {
    empty: false,
    filesLabel: '1 file changed',
    additionsLabel: '+3',
    deletionsLabel: '-0',
    ariaLabel: '1 file changed, 3 additions, 0 deletions',
  });
  assert.deepEqual(workspaceChangesView({ files: 3, additions: 42, deletions: 17 }), {
    empty: false,
    filesLabel: '3 files changed',
    additionsLabel: '+42',
    deletionsLabel: '-17',
    ariaLabel: '3 files changed, 42 additions, 17 deletions',
  });
  assert.equal(
    workspaceChangesView({ files: 2, additions: 1, deletions: 1 }).ariaLabel,
    '2 files changed, 1 addition, 1 deletion',
  );
});

test('workspaceChangesView sanitizes invalid counts', () => {
  assert.deepEqual(workspaceChangesView({ files: -1, additions: 2.5, deletions: Number.NaN }), {
    empty: true,
    filesLabel: 'No file changes',
    additionsLabel: '',
    deletionsLabel: '',
    ariaLabel: 'No file changes',
  });
  assert.equal(workspaceChangesView({ files: 1, additions: 1e9, deletions: 0 }).filesLabel, '1 file changed');
});

test('workspaceChangesButtonLabel adds the view action to the footer aria label', () => {
  assert.equal(
    workspaceChangesButtonLabel(workspaceChangesView({ files: 3, additions: 42, deletions: 17 })),
    '3 files changed, 42 additions, 17 deletions, view file changes',
  );
});
