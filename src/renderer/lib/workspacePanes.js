import { findPane, firstPaneId } from '../../shared/workspaceLayout.js';
import { summarySectionView } from './threadSummary.js';

function normalizedTitle(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

export function paneTitle(thread) {
  return normalizedTitle(thread?.title) || 'New thread';
}

export function paneSummaryView(thread) {
  return summarySectionView({
    title: thread?.title ?? '',
    summary: thread?.summary ?? '',
    summaryUpdated: thread?.summaryUpdated ?? null,
    summaryRegenerating: Boolean(thread?.summaryRegenerating),
    hasContext: Boolean(thread?.summaryHasContext),
  });
}

export function isDraftId(drafts, id) {
  if (!id || !Array.isArray(drafts)) return false;
  return drafts.some((draft) => draft?.id === id);
}

export function focusedPaneIdOf(layout) {
  if (!layout || !layout.layout) return null;
  if (
    typeof layout.focusedPaneId === 'string' &&
    layout.focusedPaneId.length > 0 &&
    findPane(layout.layout, layout.focusedPaneId)
  ) {
    return layout.focusedPaneId;
  }
  return firstPaneId(layout.layout);
}

function nodeContainsThread(node, threadId) {
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'pane') return node.threadId === threadId;
  if (node.type !== 'split') return false;
  return nodeContainsThread(node.first, threadId) || nodeContainsThread(node.second, threadId);
}

export function containsThread(layout, threadId) {
  if (threadId === null || threadId === undefined) return false;
  if (!layout || !layout.layout) return false;
  return nodeContainsThread(layout.layout, threadId);
}
