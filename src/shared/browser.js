export const BROWSER_PARTITION_PREFIX = 'persist:golemcode-browser-';
export const BROWSER_DEFAULT_WIDTH = 420;
export const BROWSER_MIN_WIDTH = 300;
export const BROWSER_MAX_WIDTH = 640;
export const BROWSER_URL_MAX_LENGTH = 2048;
export const BROWSER_STATE_VERSION = 2;
export const BROWSER_MAX_TABS = 20;
export const BROWSER_TAB_TITLE_MAX_LENGTH = 200;

const PROJECT_ID_PATTERN = /^[a-zA-Z0-9-]+$/;
const TAB_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
const SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const LOCAL_HOST_PATTERN = /^(localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])(?::\d+)?(?:[/?#]|$)/i;

function parseUrl(value) {
  try {
    return new globalThis.URL(value);
  } catch {
    return null;
  }
}

export function normalizeBrowserUrl(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > BROWSER_URL_MAX_LENGTH) return null;

  let candidate;
  if (/^https?:/i.test(text)) {
    candidate = text;
  } else if (text.startsWith('//')) {
    candidate = 'https:' + text;
  } else if (LOCAL_HOST_PATTERN.test(text)) {
    candidate = 'http://' + text;
  } else if (SCHEME_PATTERN.test(text)) {
    return null;
  } else {
    candidate = 'https://' + text;
  }

  const parsed = parseUrl(candidate);
  if (!parsed) return null;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!parsed.hostname) return null;
  if (parsed.username || parsed.password) return null;
  return parsed.href;
}

export function allowedGuestUrl(value) {
  if (typeof value !== 'string') return null;
  if (value.trim() === 'about:blank') return 'about:blank';
  return normalizeBrowserUrl(value);
}

export function browserPartition(projectId) {
  if (typeof projectId !== 'string' || !PROJECT_ID_PATTERN.test(projectId)) return null;
  return BROWSER_PARTITION_PREFIX + projectId;
}

export function isBrowserPartition(value) {
  if (typeof value !== 'string' || !value.startsWith(BROWSER_PARTITION_PREFIX)) return false;
  const suffix = value.slice(BROWSER_PARTITION_PREFIX.length);
  return Boolean(suffix) && PROJECT_ID_PATTERN.test(suffix);
}

export function clampBrowserWidth(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return BROWSER_DEFAULT_WIDTH;
  const rounded = Math.round(value);
  if (rounded < BROWSER_MIN_WIDTH) return BROWSER_MIN_WIDTH;
  if (rounded > BROWSER_MAX_WIDTH) return BROWSER_MAX_WIDTH;
  return rounded;
}

function isValidTabId(value) {
  return typeof value === 'string' && TAB_ID_PATTERN.test(value);
}

export function normalizeBrowserTabTitle(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\s+/g, ' ').slice(0, BROWSER_TAB_TITLE_MAX_LENGTH);
}

export function createBrowserTab(id, url = '') {
  if (!isValidTabId(id)) throw new Error('Browser tab is unavailable.');
  return { id, url: normalizeBrowserUrl(url) ?? '', title: '' };
}

export function defaultBrowserState() {
  return {
    version: BROWSER_STATE_VERSION,
    open: false,
    width: BROWSER_DEFAULT_WIDTH,
    activeTabId: 'tab-1',
    tabs: [createBrowserTab('tab-1')],
  };
}

function uniqueTabId(used, createId) {
  let id = createId();
  while (!isValidTabId(id) || used.has(id)) id = createId();
  return id;
}

export function normalizeBrowserState(raw, { createId = () => globalThis.crypto.randomUUID() } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaultBrowserState();

  const open = raw.open === true;
  const width = clampBrowserWidth(raw.width);
  let tabs;
  if (raw.version !== BROWSER_STATE_VERSION || !Array.isArray(raw.tabs)) {
    const tab = createBrowserTab(createId(), raw.url);
    tabs = [tab];
  } else {
    tabs = [];
    const used = new Set();
    for (const entry of raw.tabs) {
      if (tabs.length >= BROWSER_MAX_TABS) break;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const id = isValidTabId(entry.id) && !used.has(entry.id) ? entry.id : uniqueTabId(used, createId);
      used.add(id);
      tabs.push({
        id,
        url: normalizeBrowserUrl(entry.url) ?? '',
        title: normalizeBrowserTabTitle(entry.title),
      });
    }
    if (tabs.length === 0) tabs.push(createBrowserTab(uniqueTabId(used, createId)));
  }
  const activeTabId = tabs.some((tab) => tab.id === raw.activeTabId) ? raw.activeTabId : tabs[0].id;
  return { version: BROWSER_STATE_VERSION, open, width, activeTabId, tabs };
}

export function browserUserAgent(raw) {
  return String(raw ?? '')
    .replace(/\s*(?:GolemCode|golemcode|Electron)\/[\w.-]+/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
