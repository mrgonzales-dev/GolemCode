export const RIGHT_PANEL_OPEN_KEY = 'golemcode:right-panel-open';

export function parseRightPanelOpen(raw) {
  return raw === true || raw === 'true';
}
