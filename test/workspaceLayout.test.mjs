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
  normalizePaneSelection,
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

test('createDefaultLayout builds one focused split tree of every thread', () => {
  const single = createDefaultLayout(['a']);
  assert.deepEqual(single, { version: 2, focusedPaneId: single.layout.id, layout: createPane('a', single.layout.id) });
  const four = createDefaultLayout(['a', 'b', 'c', 'd']);
  assert.equal(four.version, 2);
  assert.equal(four.layout.type, 'split');
  assert.equal(four.layout.direction, 'horizontal');
  assert.equal(four.layout.first.direction, 'vertical');
  assert.deepEqual(
    listPaneIds(four.layout)
      .map((id) => findPane(four.layout, id).threadId)
      .sort(),
    ['a', 'b', 'c', 'd'],
  );
  assert.equal(four.focusedPaneId, firstPaneId(four.layout));
  const empty = createDefaultLayout([]);
  assert.equal(empty.version, 2);
  assert.equal(empty.layout.type, 'pane');
  assert.equal(empty.layout.threadId, null);
  assert.equal(empty.focusedPaneId, empty.layout.id);
});

test('normalizeProjectLayout accepts v2 tree, prunes/collapses, rejects old tab layouts', () => {
  const tree = createSplit(
    createPane('a', 'p1'),
    createSplit(createPane('gone', 'p2'), createPane(null, 'p3'), { id: 's2' }),
    { id: 's1', ratio: 0.99 },
  );
  const normalized = normalizeProjectLayout(
    { version: 2, focusedPaneId: 'missing', layout: tree },
    { validThreadIds: ['a'] },
  );
  assert.equal(normalized.version, 2);
  assert.equal(normalized.layout.type, 'split');
  assert.equal(normalized.layout.ratio, MAX_SPLIT_RATIO);
  assert.deepEqual(listPaneIds(normalized.layout), ['p1', 'p3']);
  assert.equal(normalized.focusedPaneId, 'p1');
  const duplicate = normalizeProjectLayout(
    { version: 2, focusedPaneId: 'p2', layout: createSplit(createPane('a', 'p1'), createPane('a', 'p2'), { id: 's' }) },
    { validThreadIds: ['a'] },
  );
  assert.deepEqual(listPaneIds(duplicate.layout), ['p1']);
  assert.equal(duplicate.focusedPaneId, 'p1');
  assert.equal(normalizeProjectLayout({ version: 1, activeTabId: 't', tabs: [] }, { validThreadIds: ['a'] }), null);
  assert.equal(
    normalizeProjectLayout(
      {
        version: 1,
        activeTabId: 't',
        tabs: [{ id: 't', title: 'X', focusedPaneId: 'p', layout: createPane('a', 'p') }],
      },
      { validThreadIds: ['a'] },
    ),
    null,
  );
  assert.equal(
    normalizeProjectLayout(
      { version: 2, focusedPaneId: 'x', layout: createPane('unknown', 'x') },
      { validThreadIds: [] },
    ),
    null,
  );
  assert.equal(normalizeProjectLayout(null), null);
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

test('normalizePaneSelection keeps only a valid selection reference', () => {
  assert.deepEqual(
    normalizePaneSelection({
      instanceId: 'opencode',
      providerID: 'test',
      id: 'demo',
      variant: 'high',
      extra: 1,
    }),
    { instanceId: 'opencode', providerID: 'test', id: 'demo', variant: 'high' },
  );
  assert.deepEqual(normalizePaneSelection({ providerID: 'test', id: 'demo' }), {
    providerID: 'test',
    id: 'demo',
  });
  assert.deepEqual(normalizePaneSelection({ id: 'demo', variant: 3 }), { id: 'demo' });
  assert.equal(normalizePaneSelection(null), null);
  assert.equal(normalizePaneSelection({}), null);
  assert.equal(normalizePaneSelection({ id: '' }), null);
  assert.equal(normalizePaneSelection('demo'), null);
});

test('normalizeProjectLayout preserves placeholder selection and drops thread-pane selection', () => {
  const raw = {
    version: 2,
    focusedPaneId: 'p1',
    layout: createSplit(
      { type: 'pane', id: 'p1', threadId: null, selection: { id: 'm1', providerID: 'p', variant: 'high' } },
      { type: 'pane', id: 'p2', threadId: 'a', selection: { id: 'stale', providerID: 'p' } },
      { id: 's1' },
    ),
  };
  const normalized = normalizeProjectLayout(raw, { validThreadIds: ['a'] });
  assert.deepEqual(findPane(normalized.layout, 'p1').selection, {
    id: 'm1',
    providerID: 'p',
    variant: 'high',
  });
  assert.equal(findPane(normalized.layout, 'p2').selection, undefined);

  const malformed = normalizeProjectLayout(
    {
      version: 2,
      focusedPaneId: 'p',
      layout: { type: 'pane', id: 'p', threadId: null, selection: { variant: 'high' } },
    },
    { validThreadIds: [] },
  );
  assert.equal(findPane(malformed.layout, 'p').selection, undefined);
});

test('mapPaneThread drops the placeholder selection when binding a thread', () => {
  const root = { ...createPane(null, 'p1'), selection: { id: 'm', providerID: 'p' } };
  const bound = mapPaneThread(root, 'p1', 'thread-1');
  assert.deepEqual(bound, { type: 'pane', id: 'p1', threadId: 'thread-1' });
});
