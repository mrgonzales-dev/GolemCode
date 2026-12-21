import { useCallback, useEffect, useState } from 'react';
import { GRID_MODE_KEY, parseGridMode } from '../lib/gridPreferences.js';

function readGridMode() {
  try {
    const raw = window.localStorage.getItem(GRID_MODE_KEY);
    return raw === null ? false : parseGridMode(raw);
  } catch {
    return false;
  }
}

function writeGridMode(enabled) {
  try {
    window.localStorage.setItem(GRID_MODE_KEY, enabled ? 'true' : 'false');
  } catch {
    /* Preferences stay in memory when storage is unavailable. */
  }
}

export function useGridState() {
  const [gridMode, setGridModeState] = useState(readGridMode);

  useEffect(() => {
    writeGridMode(gridMode);
  }, [gridMode]);

  const setGridMode = useCallback((next) => setGridModeState(Boolean(next)), []);
  const toggleGrid = useCallback(() => setGridModeState((previous) => !previous), []);

  return { gridMode, setGridMode, toggleGrid };
}
