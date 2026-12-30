import assert from 'node:assert/strict';
import { test } from 'node:test';
import { containsThread, focusedPaneIdOf, isDraftId, paneTitle } from '../src/renderer/lib/workspacePanes.js';
import { createDefaultLayout, firstPaneId } from '../src/shared/workspaceLayout.js';

test('focusedPaneIdOf reads v2 layout focus and repairs missing focus', () => {
  const layout = createDefaultLayout(['a', 'b']);
  assert.equal(focusedPaneIdOf(layout), layout.focusedPaneId);
  assert.equal(
    focusedPaneIdOf({ version: 2, focusedPaneId: 'gone', layout: layout.layout }),
    firstPaneId(layout.layout),
  );
  assert.equal(focusedPaneIdOf(null), null);
  assert.equal(paneTitle(null), 'New thread');
  assert.equal(paneTitle({ title: '  Parser work ' }), 'Parser work');
  assert.equal(containsThread(layout, 'a'), true);
  assert.equal(containsThread(layout, 'zzz'), false);
  assert.equal(containsThread(layout, null), false);
});

test('isDraftId matches only draft ids in the snapshot list', () => {
  const drafts = [
    { id: 'draft-1', projectId: 'p1' },
    { id: 'draft-2', projectId: 'p2' },
  ];
  assert.equal(isDraftId(drafts, 'draft-1'), true);
  assert.equal(isDraftId(drafts, 'thread-1'), false);
  assert.equal(isDraftId(drafts, ''), false);
  assert.equal(isDraftId(undefined, 'draft-1'), false);
});
