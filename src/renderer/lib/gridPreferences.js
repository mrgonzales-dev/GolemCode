export const GRID_MODE_KEY = 'golemcode:grid-mode';

export function parseGridMode(raw) {
  return raw === true || raw === 'true';
}
