import { clampBrowserWidth } from '../../shared/browser.js';

export function browserToggleState({ browserOpen = false, editorOpen = false } = {}) {
  return { pressed: !editorOpen && Boolean(browserOpen), disabled: Boolean(editorOpen) };
}

export function browserPanelVisible({ browserOpen = false, editorOpen = false } = {}) {
  return Boolean(browserOpen && !editorOpen);
}

export function resizeBrowserWidth({ startWidth, startX, currentX }) {
  return clampBrowserWidth(Number(startWidth) + (Number(startX) - Number(currentX)));
}

export function browserTabTitle(tab) {
  const title = typeof tab?.title === 'string' ? tab.title.trim() : '';
  if (title) return title;
  const url = typeof tab?.url === 'string' ? tab.url : '';
  if (url) {
    try {
      const parsed = new globalThis.URL(url);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) {
        return parsed.hostname;
      }
    } catch {
      /* Not a parseable URL; fall back to the default tab title. */
    }
  }
  return 'New tab';
}

export function pickBrowserFavicon(candidates) {
  if (!Array.isArray(candidates)) return null;
  for (const value of candidates) {
    if (typeof value !== 'string') continue;
    const url = value.trim();
    if (!url || url.length > 4096) continue;
    if (url.startsWith('https://') || url.startsWith('data:image/')) return url;
  }
  return null;
}

export function tabStatusDefaults() {
  return { loading: false, canBack: false, canForward: false, error: false };
}
