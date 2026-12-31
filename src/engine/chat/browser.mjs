import { randomUUID } from 'node:crypto';
import {
  BROWSER_MAX_TABS,
  BROWSER_STATE_VERSION,
  clampBrowserWidth,
  createBrowserTab,
  defaultBrowserState,
  normalizeBrowserState,
  normalizeBrowserTabTitle,
  normalizeBrowserUrl,
} from '../../shared/browser.js';

export function ensureBrowserState(chat, projectId) {
  if (typeof projectId !== 'string' || !projectId) return defaultBrowserState();
  const cached = chat.browserStates?.get(projectId);
  if (cached) return cached;
  let raw = null;
  if (chat.store && !chat.readOnlyRecords) raw = chat.store.getProjectBrowser(projectId);
  const state = normalizeBrowserState(raw);
  chat.browserStates?.set(projectId, state);
  if (raw && (raw.version !== BROWSER_STATE_VERSION || !Array.isArray(raw.tabs))) {
    chat.persist((store) => store.saveProjectBrowser(projectId, state));
  }
  return state;
}

export function browserSnapshot(chat) {
  const projectId = chat.currentProjectId;
  if (!projectId) return defaultBrowserState();
  return structuredClone(ensureBrowserState(chat, projectId));
}

function sameBrowserState(current, normalized) {
  return (
    current.open === normalized.open &&
    current.width === normalized.width &&
    current.activeTabId === normalized.activeTabId &&
    JSON.stringify(current.tabs) === JSON.stringify(normalized.tabs)
  );
}

function commitBrowserState(chat, projectId, current, next) {
  const normalized = normalizeBrowserState(next);
  if (sameBrowserState(current, normalized)) return current;
  chat.browserStates?.set(projectId, normalized);
  chat.persist((store) => store.saveProjectBrowser(projectId, normalized));
  chat.emit();
  return normalized;
}

export function updateBrowserState(chat, patch, projectId = chat.currentProjectId) {
  if (!projectId) throw new Error('Project is unavailable.');
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('Browser state is unavailable.');
  }
  const current = ensureBrowserState(chat, projectId);
  const next = { ...current };
  if ('open' in patch) {
    if (typeof patch.open !== 'boolean') throw new Error('Browser state is unavailable.');
    next.open = patch.open;
  }
  if ('width' in patch) next.width = clampBrowserWidth(patch.width);
  return commitBrowserState(chat, projectId, current, next);
}

function currentBrowser(chat, projectId) {
  if (!projectId) throw new Error('Project is unavailable.');
  return ensureBrowserState(chat, projectId);
}

function tabIndex(current, tabId) {
  const index = current.tabs.findIndex((tab) => tab.id === tabId);
  if (index === -1) throw new Error('Browser tab is unavailable.');
  return index;
}

function normalizeTabInputUrl(url) {
  if (url === undefined) return '';
  if (typeof url !== 'string') throw new Error('Unsupported browser address.');
  const raw = url.trim();
  if (!raw) throw new Error('Unsupported browser address.');
  const normalized = normalizeBrowserUrl(raw);
  if (!normalized) throw new Error('Unsupported browser address.');
  return normalized;
}

export function addBrowserTab(chat, input = {}, projectId = chat.currentProjectId) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Browser state is unavailable.');
  }
  const url = normalizeTabInputUrl(input.url);
  const current = currentBrowser(chat, projectId);
  if (current.tabs.length >= BROWSER_MAX_TABS) throw new Error('Browser tab limit reached.');
  const tab = createBrowserTab(randomUUID(), url);
  const activeIndex = Math.max(
    current.tabs.findIndex((entry) => entry.id === current.activeTabId),
    0,
  );
  const tabs = [...current.tabs.slice(0, activeIndex + 1), tab, ...current.tabs.slice(activeIndex + 1)];
  const next = {
    ...current,
    tabs,
    activeTabId: input.activate === false ? current.activeTabId : tab.id,
  };
  return commitBrowserState(chat, projectId, current, next);
}

export function activateBrowserTab(chat, tabId, projectId = chat.currentProjectId) {
  const current = currentBrowser(chat, projectId);
  tabIndex(current, tabId);
  if (current.activeTabId === tabId) return current;
  return commitBrowserState(chat, projectId, current, { ...current, activeTabId: tabId });
}

export function closeBrowserTab(chat, tabId, projectId = chat.currentProjectId) {
  const current = currentBrowser(chat, projectId);
  const index = tabIndex(current, tabId);
  const remaining = current.tabs.filter((tab) => tab.id !== tabId);
  let tabs;
  let activeTabId;
  if (remaining.length === 0) {
    const blank = createBrowserTab(randomUUID());
    tabs = [blank];
    activeTabId = blank.id;
  } else {
    tabs = remaining;
    activeTabId = current.activeTabId === tabId ? (remaining[index]?.id ?? remaining.at(-1).id) : current.activeTabId;
  }
  return commitBrowserState(chat, projectId, current, { ...current, tabs, activeTabId });
}

export function navigateBrowserTab(chat, tabId, url, projectId = chat.currentProjectId) {
  const current = currentBrowser(chat, projectId);
  const index = tabIndex(current, tabId);
  if (typeof url !== 'string') throw new Error('Unsupported browser address.');
  const raw = url.trim();
  let nextUrl = '';
  if (raw !== '') {
    const normalized = normalizeBrowserUrl(raw);
    if (!normalized) throw new Error('Unsupported browser address.');
    nextUrl = normalized;
  }
  if (current.tabs[index].url === nextUrl) return current;
  const tabs = current.tabs.map((entry, i) => (i === index ? { ...entry, url: nextUrl, title: '' } : entry));
  return commitBrowserState(chat, projectId, current, { ...current, tabs });
}

export function setBrowserTabTitle(chat, tabId, title, projectId = chat.currentProjectId) {
  const current = currentBrowser(chat, projectId);
  const index = tabIndex(current, tabId);
  const nextTitle = normalizeBrowserTabTitle(title);
  if (current.tabs[index].title === nextTitle) return current;
  const tabs = current.tabs.map((entry, i) => (i === index ? { ...entry, title: nextTitle } : entry));
  return commitBrowserState(chat, projectId, current, { ...current, tabs });
}

export function forgetBrowserState(chat, projectId) {
  chat.browserStates?.delete(projectId);
}
