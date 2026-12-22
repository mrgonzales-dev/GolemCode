import { useCallback, useEffect, useState } from 'react';
import { EDITOR_OPEN_KEY, parseEditorOpen } from '../lib/editorPreferences.js';

function readOpen() {
  try {
    const raw = window.localStorage.getItem(EDITOR_OPEN_KEY);
    return raw === null ? false : parseEditorOpen(raw);
  } catch {
    return false;
  }
}

function writeOpen(open) {
  try {
    window.localStorage.setItem(EDITOR_OPEN_KEY, open ? 'true' : 'false');
  } catch {
    /* Preferences stay in memory when storage is unavailable. */
  }
}

export function useEditorOpenState() {
  const [editorOpen, setEditorOpenState] = useState(readOpen);

  useEffect(() => {
    writeOpen(editorOpen);
  }, [editorOpen]);

  const setEditorOpen = useCallback((next) => {
    setEditorOpenState(Boolean(next));
  }, []);

  const toggleEditor = useCallback(() => {
    setEditorOpenState((previous) => !previous);
  }, []);

  return { editorOpen, setEditorOpen, toggleEditor };
}
