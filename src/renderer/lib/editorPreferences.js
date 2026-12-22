export const EDITOR_OPEN_KEY = 'golemcode:editor-open';

export function parseEditorOpen(raw) {
  return raw === true || raw === 'true';
}
