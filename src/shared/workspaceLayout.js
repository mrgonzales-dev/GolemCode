export const LAYOUT_VERSION = 1;
export const MIN_SPLIT_RATIO = 0.15;
export const MAX_SPLIT_RATIO = 0.85;
export const MAX_TAB_TITLE = 60;

function newId() {
  return globalThis.crypto.randomUUID();
}

export function clampRatio(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0.5;
  const clamped = Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, value));
  return Math.round(clamped * 1000) / 1000;
}

export function createPane(threadId = null, id = newId()) {
  return { type: 'pane', id, threadId };
}

export function createSplit(first, second, { direction = 'horizontal', ratio = 0.5, id = newId() } = {}) {
  return {
    type: 'split',
    id,
    direction: direction === 'vertical' ? 'vertical' : 'horizontal',
    ratio: clampRatio(ratio),
    first,
    second,
  };
}

function buildBalancedTreeAt(threadIds, depth) {
  if (threadIds.length === 0) return createPane(null);
  if (threadIds.length === 1) return createPane(threadIds[0]);
  const mid = Math.ceil(threadIds.length / 2);
  return createSplit(
    buildBalancedTreeAt(threadIds.slice(0, mid), depth + 1),
    buildBalancedTreeAt(threadIds.slice(mid), depth + 1),
    { direction: depth % 2 === 0 ? 'horizontal' : 'vertical', ratio: 0.5 },
  );
}

export function buildBalancedTree(threadIds = []) {
  return buildBalancedTreeAt(Array.isArray(threadIds) ? threadIds : [], 0);
}

export function firstPaneId(root) {
  if (!root || typeof root !== 'object') return null;
  if (root.type === 'pane') return typeof root.id === 'string' ? root.id : null;
  if (root.type !== 'split') return null;
  return firstPaneId(root.first) ?? firstPaneId(root.second);
}

export function createDefaultLayout(threadIds = []) {
  const layout = buildBalancedTree(threadIds);
  const id = newId();
  return {
    version: LAYOUT_VERSION,
    activeTabId: id,
    tabs: [{ id, title: '', focusedPaneId: firstPaneId(layout), layout }],
  };
}

export function listPaneIds(root) {
  const ids = [];
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'pane') {
      if (typeof node.id === 'string') ids.push(node.id);
      return;
    }
    if (node.type === 'split') {
      visit(node.first);
      visit(node.second);
    }
  };
  visit(root);
  return ids;
}

export function findPane(root, paneId) {
  if (!root || typeof root !== 'object') return null;
  if (root.type === 'pane') return root.id === paneId ? root : null;
  if (root.type !== 'split') return null;
  return findPane(root.first, paneId) ?? findPane(root.second, paneId);
}

export function findPaneByThread(root, threadId) {
  if (threadId === null || threadId === undefined) return null;
  if (!root || typeof root !== 'object') return null;
  if (root.type === 'pane') return root.threadId === threadId ? root : null;
  if (root.type !== 'split') return null;
  return findPaneByThread(root.first, threadId) ?? findPaneByThread(root.second, threadId);
}

function updatePane(root, paneId, update) {
  if (!root || typeof root !== 'object') return null;
  if (root.type === 'pane') {
    if (root.id !== paneId) return null;
    return update(root);
  }
  if (root.type !== 'split') return null;
  const first = updatePane(root.first, paneId, update);
  if (first) return { ...root, first };
  const second = updatePane(root.second, paneId, update);
  if (second) return { ...root, second };
  return null;
}

export function insertPane(root, targetPaneId, newPane, direction = 'horizontal') {
  return updatePane(root, targetPaneId, (pane) => createSplit(pane, newPane, { direction }));
}

function removeNode(node, paneId) {
  if (!node || typeof node !== 'object') return null;
  if (node.type === 'pane') return node.id === paneId ? null : node;
  if (node.type !== 'split') return null;
  const first = removeNode(node.first, paneId);
  const second = removeNode(node.second, paneId);
  if (!first) return second;
  if (!second) return first;
  return { ...node, first, second };
}

export function removePane(root, paneId) {
  if (!findPane(root, paneId)) return null;
  return removeNode(root, paneId);
}

export function mapPaneThread(root, paneId, threadId) {
  return updatePane(root, paneId, (pane) => ({ ...pane, threadId }));
}

export function replacePane(root, paneId, replacement) {
  return updatePane(root, paneId, () => replacement);
}

function updateSplitRatioAt(node, splitId, ratio) {
  if (!node || typeof node !== 'object') return null;
  if (node.type !== 'split') return null;
  if (node.id === splitId) return { ...node, ratio };
  const first = updateSplitRatioAt(node.first, splitId, ratio);
  if (first) return { ...node, first };
  const second = updateSplitRatioAt(node.second, splitId, ratio);
  if (second) return { ...node, second };
  return null;
}

export function updateSplitRatio(root, splitId, ratio) {
  return updateSplitRatioAt(root, splitId, clampRatio(ratio));
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function normalizeTabTitle(title) {
  if (typeof title !== 'string') return '';
  return title.replace(/\s+/g, ' ').trim().slice(0, MAX_TAB_TITLE).trim();
}

function normalizeNode(raw, ctx) {
  if (!isPlainObject(raw)) return null;
  if (raw.type === 'pane') return normalizePane(raw, ctx);
  if (raw.type === 'split') return normalizeSplit(raw, ctx);
  return null;
}

function normalizePane(raw, ctx) {
  const { id, threadId } = raw;
  if (typeof id !== 'string' || id.length === 0 || ctx.seenIds.has(id)) return null;
  if (threadId !== null) {
    if (typeof threadId !== 'string' || threadId.length === 0) return null;
    if (!ctx.validThreadIds.has(threadId) || ctx.seenThreadIds.has(threadId)) return null;
  }
  ctx.seenIds.add(id);
  if (threadId !== null) ctx.seenThreadIds.add(threadId);
  return { type: 'pane', id, threadId };
}

function normalizeSplit(raw, ctx) {
  const { id, direction, ratio } = raw;
  if (typeof id !== 'string' || id.length === 0 || ctx.seenIds.has(id)) return null;
  if (direction !== 'horizontal' && direction !== 'vertical') return null;
  if (typeof ratio !== 'number' || !Number.isFinite(ratio)) return null;
  ctx.seenIds.add(id);
  const first = normalizeNode(raw.first, ctx);
  const second = normalizeNode(raw.second, ctx);
  if (!first || !second) {
    ctx.seenIds.delete(id);
    return first ?? second ?? null;
  }
  return { type: 'split', id, direction, ratio: clampRatio(ratio), first, second };
}

function normalizeTab(raw, ctx) {
  if (!isPlainObject(raw)) return null;
  const { id } = raw;
  if (typeof id !== 'string' || id.length === 0 || ctx.seenIds.has(id)) return null;
  ctx.seenIds.add(id);
  const layout = normalizeNode(raw.layout, ctx);
  if (!layout) {
    ctx.seenIds.delete(id);
    return null;
  }
  const focusedPaneId =
    typeof raw.focusedPaneId === 'string' && findPane(layout, raw.focusedPaneId)
      ? raw.focusedPaneId
      : firstPaneId(layout);
  return { id, title: normalizeTabTitle(raw.title), focusedPaneId, layout };
}

export function normalizeProjectLayout(raw, { validThreadIds = [] } = {}) {
  if (!isPlainObject(raw) || raw.version !== LAYOUT_VERSION) return null;
  if (!Array.isArray(raw.tabs) || raw.tabs.length === 0) return null;
  const ctx = {
    seenIds: new Set(),
    seenThreadIds: new Set(),
    validThreadIds: new Set(Array.isArray(validThreadIds) ? validThreadIds : []),
  };
  const tabs = [];
  for (const rawTab of raw.tabs) {
    const tab = normalizeTab(rawTab, ctx);
    if (tab) tabs.push(tab);
  }
  if (tabs.length === 0) return null;
  const activeTabId = tabs.some((tab) => tab.id === raw.activeTabId) ? raw.activeTabId : tabs[0].id;
  return { version: LAYOUT_VERSION, activeTabId, tabs };
}
