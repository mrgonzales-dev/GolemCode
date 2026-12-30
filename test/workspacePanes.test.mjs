import assert from 'node:assert/strict';
import { test } from 'node:test';
import { containsThread, focusedPaneIdOf, paneTitle } from '../src/renderer/lib/workspacePanes.js';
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
