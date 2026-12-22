export const RIGHT_PANEL_OPEN_KEY = 'golemcode:right-panel-open';

export function parseRightPanelOpen(raw) {
  return raw === true || raw === 'true';
}

export function threadDetailsToggleState({ rightPanelOpen, workspaceMode }) {
  const disabled = Boolean(workspaceMode);
  return {
    pressed: !disabled && Boolean(rightPanelOpen),
    disabled,
  };
}
