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
