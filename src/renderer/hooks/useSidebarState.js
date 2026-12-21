import { useCallback, useEffect, useState } from 'react';
import {
  CHAT_ORDER_KEY,
  COLLAPSED_KEY,
  DEFAULT_SIDEBAR_WIDTH,
  PROJECT_ORDER_KEY,
  SCOPE_KEY,
  SIDEBAR_OPEN_KEY,
  SIDEBAR_WIDTH_KEY,
  clampSidebarWidth,
  parseChatOrder,
  parseSidebarOpen,
  parseSidebarWidth,
  parseStringArray,
  removeProjectFromList,
  revealProjectInScope,
  toggleCollapsedProject as toggleCollapsedProjectList,
  toggleScopeProject as toggleScopeProjectList,
} from '../lib/sidebarPreferences.js';
import {
  SEARCH_HISTORY_KEY,
  parseSearchHistory,
  rememberSearchQuery as rememberSearchQueryEntry,
} from '../lib/sidebarSearch.js';

const NARROW_QUERY = '(max-width: 759px)';

function readStorage(key, parse, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null ? fallback : parse(raw);
  } catch {
    return fallback;
  }
}

function writeStorage(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* Preferences stay in memory when storage is unavailable. */
  }
}

function readNarrow() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(NARROW_QUERY).matches;
}

export function useSidebarState() {
  const [sidebarOpen, setSidebarOpen] = useState(() => readStorage(SIDEBAR_OPEN_KEY, parseSidebarOpen, true));
  const [sidebarWidth, setSidebarWidthState] = useState(() =>
    readStorage(SIDEBAR_WIDTH_KEY, parseSidebarWidth, DEFAULT_SIDEBAR_WIDTH),
  );
  const [scopeProjectIds, setScopeProjectIdsState] = useState(() => readStorage(SCOPE_KEY, parseStringArray, []));
  const [collapsedProjectIds, setCollapsedProjectIds] = useState(() =>
    readStorage(COLLAPSED_KEY, parseStringArray, []),
  );
  const [projectOrder, setProjectOrderState] = useState(() => readStorage(PROJECT_ORDER_KEY, parseStringArray, []));
  const [chatOrder, setChatOrderState] = useState(() => readStorage(CHAT_ORDER_KEY, parseChatOrder, {}));
  const [searchHistory, setSearchHistory] = useState(() => readStorage(SEARCH_HISTORY_KEY, parseSearchHistory, []));
  const [isNarrow, setIsNarrow] = useState(readNarrow);
  const [overlayOpen, setOverlayOpen] = useState(false);

  useEffect(() => {
    writeStorage(SIDEBAR_OPEN_KEY, sidebarOpen ? 'true' : 'false');
  }, [sidebarOpen]);

  useEffect(() => {
    writeStorage(SIDEBAR_WIDTH_KEY, String(sidebarWidth));
  }, [sidebarWidth]);

  useEffect(() => {
    writeStorage(SCOPE_KEY, JSON.stringify(scopeProjectIds));
  }, [scopeProjectIds]);

  useEffect(() => {
    writeStorage(COLLAPSED_KEY, JSON.stringify(collapsedProjectIds));
  }, [collapsedProjectIds]);

  useEffect(() => {
    writeStorage(PROJECT_ORDER_KEY, JSON.stringify(projectOrder));
  }, [projectOrder]);

  useEffect(() => {
    writeStorage(CHAT_ORDER_KEY, JSON.stringify(chatOrder));
  }, [chatOrder]);

  useEffect(() => {
    writeStorage(SEARCH_HISTORY_KEY, JSON.stringify(searchHistory));
  }, [searchHistory]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia(NARROW_QUERY);
    const onChange = (event) => {
      setIsNarrow(event.matches);
      setOverlayOpen(false);
    };
    media.addEventListener?.('change', onChange);
    return () => media.removeEventListener?.('change', onChange);
  }, []);

  const toggleSidebar = useCallback(() => {
    if (isNarrow) setOverlayOpen((value) => !value);
    else setSidebarOpen((value) => !value);
  }, [isNarrow]);

  const closeOverlay = useCallback(() => setOverlayOpen(false), []);

  const setSidebarWidth = useCallback((width) => setSidebarWidthState(clampSidebarWidth(width)), []);

  const resetSidebarWidth = useCallback(() => setSidebarWidthState(DEFAULT_SIDEBAR_WIDTH), []);

  const setScopeProjectIds = useCallback((next) => {
    const array = Array.isArray(next) ? next : [];
    setScopeProjectIdsState([...new Set(array.filter((entry) => typeof entry === 'string'))]);
  }, []);

  const toggleScopeProject = useCallback((projectId) => {
    setScopeProjectIdsState((previous) => toggleScopeProjectList(previous, projectId));
  }, []);

  const revealProject = useCallback((projectId) => {
    setScopeProjectIdsState((previous) => revealProjectInScope(previous, projectId));
  }, []);

  const toggleProjectCollapsed = useCallback((projectId) => {
    setCollapsedProjectIds((previous) => toggleCollapsedProjectList(previous, projectId));
  }, []);

  const expandProject = useCallback((projectId) => {
    setCollapsedProjectIds((previous) => {
      const next = removeProjectFromList(previous, projectId);
      return next.length === previous.length ? previous : next;
    });
  }, []);

  const setProjectOrder = useCallback((next) => {
    const clean = Array.isArray(next) ? [...new Set(next.filter((id) => typeof id === 'string' && id))] : [];
    setProjectOrderState(clean);
  }, []);

  const setChatOrder = useCallback((projectId, next) => {
    if (typeof projectId !== 'string' || !projectId || !Array.isArray(next)) return;
    const clean = [...new Set(next.filter((id) => typeof id === 'string' && id))];
    setChatOrderState((previous) => {
      if (clean.length === 0) {
        if (!Object.hasOwn(previous, projectId)) return previous;
        const copy = { ...previous };
        delete copy[projectId];
        return copy;
      }
      const current = previous[projectId];
      if (current && current.length === clean.length && current.every((id, index) => id === clean[index])) {
        return previous;
      }
      return { ...previous, [projectId]: clean };
    });
  }, []);

  const rememberSearch = useCallback((query) => {
    setSearchHistory((previous) => rememberSearchQueryEntry(previous, query));
  }, []);

  const clearSearchHistory = useCallback(() => setSearchHistory([]), []);

  const forgetProject = useCallback((projectId) => {
    setScopeProjectIdsState((previous) => {
      const next = removeProjectFromList(previous, projectId);
      return next.length === previous.length ? previous : next;
    });
    setCollapsedProjectIds((previous) => {
      const next = removeProjectFromList(previous, projectId);
      return next.length === previous.length ? previous : next;
    });
    setProjectOrderState((previous) => {
      const next = removeProjectFromList(previous, projectId);
      return next.length === previous.length ? previous : next;
    });
    setChatOrderState((previous) => {
      if (!Object.hasOwn(previous, projectId)) return previous;
      const next = { ...previous };
      delete next[projectId];
      return next;
    });
  }, []);

  return {
    sidebarOpen,
    sidebarWidth,
    scopeProjectIds,
    collapsedProjectIds,
    projectOrder,
    chatOrder,
    searchHistory,
    isNarrow,
    overlayOpen,
    visible: isNarrow ? overlayOpen : sidebarOpen,
    toggleSidebar,
    closeOverlay,
    setSidebarWidth,
    resetSidebarWidth,
    setScopeProjectIds,
    toggleScopeProject,
    revealProject,
    toggleProjectCollapsed,
    expandProject,
    forgetProject,
    setProjectOrder,
    setChatOrder,
    rememberSearch,
    clearSearchHistory,
  };
}
