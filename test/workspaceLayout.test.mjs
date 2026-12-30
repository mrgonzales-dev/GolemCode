import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  clampRatio,
  createDefaultLayout,
  createPane,
  createSplit,
  findPane,
  findPaneByThread,
  firstPaneId,
  insertPane,
  listPaneIds,
  mapPaneThread,
  normalizeProjectLayout,
  removePane,
  replacePane,
  updateSplitRatio,
} from '../src/shared/workspaceLayout.js';

test('clampRatio keeps finite ratios in range and defaults invalid input', () => {
  assert.equal(clampRatio(0.4), 0.4);
  assert.equal(clampRatio(0.01), MIN_SPLIT_RATIO);
  assert.equal(clampRatio(4), MAX_SPLIT_RATIO);
  assert.equal(clampRatio(Number.NaN), 0.5);
  assert.equal(clampRatio('x'), 0.5);
});

test('createDefaultLayout builds one tab with a balanced tree of every thread', () => {
  const single = createDefaultLayout(['a']);
  assert.equal(single.version, 1);
  assert.equal(single.tabs.length, 1);
  assert.equal(single.tabs[0].title, '');
  assert.deepEqual(findPane(single.tabs[0].layout, single.tabs[0].focusedPaneId).threadId, 'a');
  const four = createDefaultLayout(['a', 'b', 'c', 'd']);
  const root = four.tabs[0].layout;
  assert.equal(root.type, 'split');
  assert.equal(root.direction, 'horizontal');
  assert.equal(root.first.type, 'split');
  assert.equal(root.first.direction, 'vertical');
  assert.deepEqual(
    listPaneIds(root)
      .map((id) => findPane(root, id).threadId)
      .sort(),
    ['a', 'b', 'c', 'd'],
  );
  const empty = createDefaultLayout([]);
  assert.equal(empty.tabs[0].layout.type, 'pane');
  assert.equal(empty.tabs[0].layout.threadId, null);
});

test('normalizeProjectLayout prunes unknown/duplicate threads, collapses splits, clamps ratios', () => {
  const tabId = 'tab-1';
  const p1 = createPane('a', 'p1');
  const p2 = createPane('deleted', 'p2');
  const p3 = createPane('a', 'p3'); // duplicate thread
  const p4 = createPane(null, 'p4');
  const inner = createSplit(p1, p2, { direction: 'vertical', ratio: 9, id: 's-inner' });
  const tree = createSplit(inner, p3, { direction: 'horizontal', ratio: -2, id: 's-root' });
  const raw = {
    version: 1,
    activeTabId: 'missing',
    tabs: [
      {
        id: tabId,
        title: 'x'.repeat(80),
        focusedPaneId: 'gone',
        layout: createSplit(tree, p4, { id: 's-outer', ratio: 0.5 }),
      },
    ],
  };
  const normalized = normalizeProjectLayout(raw, { validThreadIds: ['a'] });
  assert.equal(normalized.activeTabId, tabId);
  assert.equal(normalized.tabs[0].title.length, 60);
  assert.deepEqual(listPaneIds(normalized.tabs[0].layout).sort(), ['p1', 'p4']);
  assert.equal(findPane(normalized.tabs[0].layout, 'p1').threadId, 'a');
  assert.equal(findPane(normalized.tabs[0].layout, 'p4').threadId, null);
  assert.equal(normalized.tabs[0].focusedPaneId, 'p1');
  assert.equal(normalizeProjectLayout({ version: 1, tabs: [] }), null);
  assert.equal(normalizeProjectLayout({ version: 2, tabs: raw.tabs }), null);
  const clamped = normalizeProjectLayout(
    {
      version: 1,
      activeTabId: 't',
      tabs: [
        {
          id: 't',
          title: 'T',
          focusedPaneId: 'x',
          layout: createSplit(createPane('a', 'x'), createPane('b', 'y'), { id: 's', ratio: 0.99 }),
        },
      ],
    },
    { validThreadIds: ['a', 'b'] },
  );
  assert.equal(clamped.tabs[0].layout.ratio, MAX_SPLIT_RATIO);
});

test('insert, remove, replace, map and ratio helpers do not mutate input', () => {
  const root = createSplit(createPane('a', 'p1'), createPane('b', 'p2'), {
    id: 's1',
    direction: 'horizontal',
    ratio: 0.5,
  });
  const inserted = insertPane(root, 'p2', createPane(null, 'p3'), 'vertical');
  assert.deepEqual(listPaneIds(inserted), ['p1', 'p2', 'p3']);
  assert.equal(findPane(inserted, 'p3').threadId, null);
  assert.equal(listPaneIds(root).length, 2);
  const removed = removePane(inserted, 'p2');
  assert.deepEqual(listPaneIds(removed).sort(), ['p1', 'p3']);
  assert.equal(removePane(root, 'p1').type, 'pane');
  assert.equal(removePane(root, 'p1').id, 'p2');
  assert.equal(removePane(createPane('a', 'only'), 'only'), null);
  assert.notEqual(removePane(root, 'p1'), root);
  const mapped = mapPaneThread(root, 'p2', 'c');
  assert.equal(findPaneByThread(mapped, 'c').id, 'p2');
  assert.equal(findPaneByThread(root, 'c'), null);
  const replaced = replacePane(root, 'p1', createPane(null, 'fresh'));
  assert.deepEqual(listPaneIds(replaced), ['fresh', 'p2']);
  assert.equal(firstPaneId(replaced), 'fresh');
  assert.equal(updateSplitRatio(root, 's1', 0.25).ratio, 0.25);
  assert.equal(updateSplitRatio(root, 'nope', 0.25), null);
  assert.equal(insertPane(root, 'nope', createPane(null, 'x'), 'horizontal'), null);
});
