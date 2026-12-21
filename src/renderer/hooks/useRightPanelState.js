import { useCallback, useEffect, useState } from 'react';
import { RIGHT_PANEL_OPEN_KEY, parseRightPanelOpen } from '../lib/rightPanel.js';

function readOpen() {
  try {
    const raw = window.localStorage.getItem(RIGHT_PANEL_OPEN_KEY);
    return raw === null ? false : parseRightPanelOpen(raw);
  } catch {
    return false;
  }
}

function writeOpen(open) {
  try {
    window.localStorage.setItem(RIGHT_PANEL_OPEN_KEY, open ? 'true' : 'false');
  } catch {
    /* Preferences stay in memory when storage is unavailable. */
  }
}

export function useRightPanelState() {
  const [rightPanelOpen, setRightPanelOpenState] = useState(readOpen);

  useEffect(() => {
    writeOpen(rightPanelOpen);
  }, [rightPanelOpen]);

  const setRightPanelOpen = useCallback((next) => {
    setRightPanelOpenState(Boolean(next));
  }, []);

  const toggleRightPanel = useCallback(() => {
    setRightPanelOpenState((previous) => !previous);
  }, []);

  return { rightPanelOpen, setRightPanelOpen, toggleRightPanel };
}
