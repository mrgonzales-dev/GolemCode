import { firstPaneId } from '../../shared/workspaceLayout.js';

function normalizedTitle(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function lookupThread(threadsById, threadId) {
  if (!threadsById || threadId === null || threadId === undefined) return null;
  if (threadsById instanceof Map) return threadsById.get(threadId) ?? null;
  return threadsById[threadId] ?? null;
}

function firstThreadTitle(node, threadsById) {
  if (!node || typeof node !== 'object') return '';
  if (node.type === 'pane') {
    const thread = lookupThread(threadsById, node.threadId);
    return normalizedTitle(thread?.title);
  }
  if (node.type === 'split') {
    return firstThreadTitle(node.first, threadsById) || firstThreadTitle(node.second, threadsById);
  }
  return '';
}

export function paneTitle(thread) {
  return normalizedTitle(thread?.title) || 'New thread';
}

export function tabDisplayTitle(tab, threadsById) {
  const ownTitle = normalizedTitle(tab?.title);
  if (ownTitle) return ownTitle;
  const fallback = firstThreadTitle(tab?.layout, threadsById);
  return fallback || 'New tab';
}

export function focusedPaneIdOf(layout) {
  if (!layout || !Array.isArray(layout.tabs) || layout.tabs.length === 0) return null;
  const tab = layout.tabs.find((entry) => entry.id === layout.activeTabId) ?? layout.tabs[0];
  if (typeof tab?.focusedPaneId === 'string' && tab.focusedPaneId.length > 0) return tab.focusedPaneId;
  return firstPaneId(tab?.layout);
}

function nodeContainsThread(node, threadId) {
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'pane') return node.threadId === threadId;
  if (node.type !== 'split') return false;
  return nodeContainsThread(node.first, threadId) || nodeContainsThread(node.second, threadId);
}

export function containsThread(layout, threadId) {
  if (threadId === null || threadId === undefined) return false;
  if (!layout || !Array.isArray(layout.tabs)) return false;
  return layout.tabs.some((tab) => nodeContainsThread(tab?.layout, threadId));
}
