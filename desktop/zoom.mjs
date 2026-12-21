const ZOOM_IN = new Set(['+', '=']);
const ZOOM_OUT = new Set(['-', '_']);
const ZOOM_RESET = new Set(['0']);
const ZOOM_IN_CODES = new Set(['Equal', 'NumpadAdd']);
const ZOOM_OUT_CODES = new Set(['Minus', 'NumpadSubtract']);
const ZOOM_RESET_CODES = new Set(['Digit0', 'Numpad0']);

const ZOOM_STEP = 0.5;
const MIN_ZOOM_LEVEL = -3;
const MAX_ZOOM_LEVEL = 4;

export function zoomAction(input) {
  if (!input || input.type !== 'keyDown' || input.alt || input.isComposing) return null;
  if (!(input.control || input.meta)) return null;
  if (ZOOM_IN.has(input.key) || ZOOM_IN_CODES.has(input.code)) return 'in';
  if (ZOOM_OUT.has(input.key) || ZOOM_OUT_CODES.has(input.code)) return 'out';
  if (ZOOM_RESET.has(input.key) || ZOOM_RESET_CODES.has(input.code)) return 'reset';
  return null;
}

export function nextZoomLevel(level, action) {
  if (action === 'reset') return 0;
  if (action !== 'in' && action !== 'out') return level;
  const direction = action === 'in' ? 1 : -1;
  return Math.max(MIN_ZOOM_LEVEL, Math.min(MAX_ZOOM_LEVEL, level + direction * ZOOM_STEP));
}
