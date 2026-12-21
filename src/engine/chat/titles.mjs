export const TITLE_MAX_CHARS = 80;

export function sanitizeGeneratedTitle(raw) {
  if (typeof raw !== 'string') return null;
  let text = raw.replace(/\r\n?/g, '\n').trim();
  if (!text) return null;
  const fenced = /^```[^\n]*\n([\s\S]*?)(?:\n```)?$/.exec(text);
  if (fenced) text = fenced[1];
  const line = text
    .split('\n')
    .map((entry) => entry.trim())
    .find(Boolean);
  if (!line) return null;
  let title = line
    .replace(/^(?:#+\s*|title\s*[:：]\s*)/i, '')
    .replace(/^["'`*“”‘’]+/, '')
    .replace(/["'`*“”‘’]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.。]+$/, '')
    .trim();
  if (!title || /^new chat$/i.test(title)) return null;
  if (title.length > TITLE_MAX_CHARS) title = title.slice(0, TITLE_MAX_CHARS).trimEnd();
  return title || null;
}
