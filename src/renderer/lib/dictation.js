const HIGH_SURROGATE = 0xd800;
const LOW_SURROGATE = 0xdc00;

function isHigh(code) {
  return code >= HIGH_SURROGATE && code <= 0xdbff;
}

function isLow(code) {
  return code >= LOW_SURROGATE && code <= 0xdfff;
}

function clampIndex(value, fallback, length) {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.trunc(value), 0), length);
}

function alignSelection(text, start, end) {
  const length = text.length;
  let from = clampIndex(start, length, length);
  let to = clampIndex(end, length, length);
  if (from > to) [from, to] = [to, from];
  if (from > 0 && from < length && isHigh(text.charCodeAt(from - 1)) && isLow(text.charCodeAt(from))) {
    from -= 1;
  }
  if (to > 0 && to < length && isHigh(text.charCodeAt(to - 1)) && isLow(text.charCodeAt(to))) {
    to += 1;
  }
  return { start: from, end: to };
}

export function insertDictation(current, transcript, maxLength = 64000) {
  const text = typeof current?.text === 'string' ? current.text : '';
  const selection = alignSelection(text, current?.selection?.start, current?.selection?.end);
  const spoken = String(transcript ?? '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!spoken) return { text, selection, inserted: false };

  const { start, end } = selection;
  const before = text.slice(0, start);
  const after = text.slice(end);
  const prefix = before && !/\s$/.test(before) ? ' ' : '';
  const suffix = after && !/^\s/.test(after) ? ' ' : '';
  const fixed = before.length + prefix.length + suffix.length + after.length;
  const available = maxLength - fixed;
  if (available <= 0) return { text, selection, inserted: false };

  let inserted = spoken.length > available ? spoken.slice(0, available) : spoken;
  if (isHigh(inserted.charCodeAt(inserted.length - 1))) inserted = inserted.slice(0, -1);
  inserted = inserted.replace(/\s+$/, '');
  if (!inserted) return { text, selection, inserted: false };

  const next = before + prefix + inserted + suffix + after;
  const caret = before.length + prefix.length + inserted.length + suffix.length;
  return { text: next, selection: { start: caret, end: caret }, inserted: true };
}
