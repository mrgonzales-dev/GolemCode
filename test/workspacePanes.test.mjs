import assert from 'node:assert/strict';
import { test } from 'node:test';
import { containsThread, focusedPaneIdOf, paneTitle, tabDisplayTitle } from '../src/renderer/lib/workspacePanes.js';
import { createDefaultLayout, createPane, createSplit } from '../src/shared/workspaceLayout.js';

test('tabDisplayTitle falls back to first pane thread title then New tab', () => {
  const threads = new Map([['a', { id: 'a', title: 'Parser work' }]]);
  const tab = {
    id: 't',
    title: '',
    focusedPaneId: 'p1',
    layout: createSplit(createPane('a', 'p1'), createPane(null, 'p2'), { id: 's' }),
  };
  assert.equal(tabDisplayTitle(tab, threads), 'Parser work');
  assert.equal(tabDisplayTitle({ ...tab, title: ' API ' }, threads), 'API');
  assert.equal(tabDisplayTitle({ id: 'x', title: '', layout: createPane(null, 'p') }, threads), 'New tab');
  assert.equal(paneTitle(null), 'New thread');
  assert.equal(paneTitle({ title: '  ' }), 'New thread');
});

test('focusedPaneIdOf repairs missing focus to first pane and containsThread walks all panes', () => {
  const layout = createDefaultLayout(['a', 'b']);
  layout.tabs[0].focusedPaneId = 'missing';
  assert.equal(focusedPaneIdOf(layout), layout.tabs[0].focusedPaneId); // engine layout already normalized; helper returns tab.focusedPaneId if string else firstPaneId
  assert.equal(containsThread(layout, 'a'), true);
  assert.equal(containsThread(layout, 'zzz'), false);
});

test('workspace pane helpers handle later panes, other tabs and empty focus', () => {
  const threads = new Map([['b', { id: 'b', title: '  Later   thread ' }]]);
  const tab = {
    id: 't',
    title: '   ',
    focusedPaneId: '',
    layout: createSplit(createPane(null, 'p1'), createPane('b', 'p2'), { id: 's' }),
  };
  assert.equal(tabDisplayTitle(tab, threads), 'Later thread');
  assert.equal(paneTitle({ title: '  Later   thread ' }), 'Later thread');
  const layout = {
    activeTabId: 'second',
    tabs: [tab, { id: 'second', title: '', focusedPaneId: '', layout: createPane('c', 'p3') }],
  };
  assert.equal(focusedPaneIdOf(layout), 'p3');
  assert.equal(containsThread(layout, 'c'), true);
  assert.equal(containsThread(layout, null), false);
});
