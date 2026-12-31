import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  containsThread,
  focusedPaneIdOf,
  isDraftId,
  paneSummaryView,
  paneTitle,
} from '../src/renderer/lib/workspacePanes.js';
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

test('paneSummaryView maps workspace thread summary fields for the dropdown', () => {
  const ready = paneSummaryView({
    title: '  Workflow tool status ',
    summary: '  Shipping the summary dropdown.  ',
    summaryUpdated: 42,
    summaryHasContext: true,
    summaryRegenerating: false,
  });
  assert.equal(ready.status, 'ready');
  assert.equal(ready.title, 'Workflow tool status');
  assert.equal(ready.text, 'Shipping the summary dropdown.');
  assert.equal(ready.updated, 42);
  assert.equal(ready.canUpdate, true);

  const updating = paneSummaryView({
    title: 'Workflow tool status',
    summary: 'Shipping the summary dropdown.',
    summaryHasContext: true,
    summaryRegenerating: true,
  });
  assert.equal(updating.loading, true);
  assert.equal(updating.canUpdate, false);
  assert.equal(updating.text, 'Shipping the summary dropdown.');

  const empty = paneSummaryView(null);
  assert.equal(empty.status, 'empty');
  assert.equal(empty.title, '');
  assert.equal(empty.text, '');
  assert.equal(empty.canUpdate, false);
});
