import { useCallback, useEffect, useState } from 'react';
import {
  RIGHT_PANEL_OPEN_BY_THREAD_KEY,
  RIGHT_PANEL_OPEN_KEY,
  parseRightPanelOpenByThread,
  seedLegacyRightPanelOpen,
  setThreadRightPanelOpen,
  toggleThreadRightPanel,
} from '../lib/rightPanel.js';

function readOpenByThread() {
  try {
    const raw = window.localStorage.getItem(RIGHT_PANEL_OPEN_BY_THREAD_KEY);
    return raw === null ? {} : parseRightPanelOpenByThread(raw);
  } catch {
    return {};
  }
}

function writeOpenByThread(openByThread) {
  try {
    window.localStorage.setItem(RIGHT_PANEL_OPEN_BY_THREAD_KEY, JSON.stringify(openByThread));
  } catch {
    /* Preferences stay in memory when storage is unavailable. */
  }
}

function readLegacyOpen() {
  try {
    return window.localStorage.getItem(RIGHT_PANEL_OPEN_KEY);
  } catch {
    return null;
  }
}

function clearLegacyOpen() {
  try {
    window.localStorage.removeItem(RIGHT_PANEL_OPEN_KEY);
  } catch {
    /* Preferences stay in memory when storage is unavailable. */
  }
}

function normalizeThreadId(threadId) {
  return typeof threadId === 'string' && threadId ? threadId : '';
}

function readState(threadId) {
  const openByThread = readOpenByThread();
  const legacyRaw = readLegacyOpen();
  if (legacyRaw === null) {
    return { openByThread, legacyRaw: null, legacyHandled: true };
  }
  if (!threadId) {
    return { openByThread, legacyRaw, legacyHandled: false };
  }
  return {
    openByThread: seedLegacyRightPanelOpen(openByThread, threadId, legacyRaw),
    legacyRaw,
    legacyHandled: true,
  };
}

export function useRightPanelState(threadId = null) {
  const activeThreadId = normalizeThreadId(threadId);
  const [panelState, setPanelState] = useState(() => readState(activeThreadId));

  if (!panelState.legacyHandled && activeThreadId) {
    setPanelState({
      openByThread: seedLegacyRightPanelOpen(panelState.openByThread, activeThreadId, panelState.legacyRaw),
      legacyRaw: panelState.legacyRaw,
      legacyHandled: true,
    });
  }

  useEffect(() => {
    writeOpenByThread(panelState.openByThread);
  }, [panelState.openByThread]);

  useEffect(() => {
    if (panelState.legacyRaw !== null && panelState.legacyHandled) clearLegacyOpen();
  }, [panelState.legacyRaw, panelState.legacyHandled]);

  const { openByThread } = panelState;
  const rightPanelOpen = activeThreadId ? Boolean(openByThread[activeThreadId]) : false;

  const setRightPanelOpen = useCallback(
    (next, target = activeThreadId) => {
      if (!target) return;
      setPanelState((previous) => ({
        ...previous,
        openByThread: setThreadRightPanelOpen(previous.openByThread, target, next),
      }));
    },
    [activeThreadId],
  );

  const toggleRightPanel = useCallback(() => {
    if (!activeThreadId) return;
    setPanelState((previous) => ({
      ...previous,
      openByThread: toggleThreadRightPanel(previous.openByThread, activeThreadId),
    }));
  }, [activeThreadId]);

  return { rightPanelOpen, setRightPanelOpen, toggleRightPanel };
}
