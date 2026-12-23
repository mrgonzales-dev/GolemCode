import { useCallback, useEffect, useRef, useState } from 'react';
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

export function useRightPanelState(threadId = null) {
  const [openByThread, setOpenByThread] = useState(readOpenByThread);
  const legacyChecked = useRef(false);
  const activeThreadId = typeof threadId === 'string' && threadId ? threadId : '';

  useEffect(() => {
    writeOpenByThread(openByThread);
  }, [openByThread]);

  useEffect(() => {
    if (legacyChecked.current) return;
    const legacyRaw = readLegacyOpen();
    if (legacyRaw === null) {
      legacyChecked.current = true;
      return;
    }
    if (!activeThreadId) return;
    legacyChecked.current = true;
    setOpenByThread((previous) => seedLegacyRightPanelOpen(previous, activeThreadId, legacyRaw));
    clearLegacyOpen();
  }, [activeThreadId]);

  const rightPanelOpen = activeThreadId ? Boolean(openByThread[activeThreadId]) : false;

  const setRightPanelOpen = useCallback(
    (next) => {
      if (!activeThreadId) return;
      setOpenByThread((previous) => setThreadRightPanelOpen(previous, activeThreadId, next));
    },
    [activeThreadId],
  );

  const toggleRightPanel = useCallback(() => {
    if (!activeThreadId) return;
    setOpenByThread((previous) => toggleThreadRightPanel(previous, activeThreadId));
  }, [activeThreadId]);

  return { rightPanelOpen, setRightPanelOpen, toggleRightPanel };
}
