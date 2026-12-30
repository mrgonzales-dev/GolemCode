export const MAX_SAVED_DRAFTS = 80;

export function readDraft(map, key) {
  if (!map || key === undefined || key === null || !map.has(key)) return null;
  const draft = map.get(key);
  if (!draft || typeof draft !== 'object') return null;
  return {
    text: typeof draft.text === 'string' ? draft.text : '',
    attachments: Array.isArray(draft.attachments) ? draft.attachments : [],
  };
}

export function writeDraft(map, key, { text = '', attachments = [] } = {}) {
  if (!map || key === undefined || key === null) return;
  map.delete(key);
  map.set(key, { text, attachments });
  while (map.size > MAX_SAVED_DRAFTS) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

export function clearDraft(map, key) {
  if (!map || key === undefined || key === null) return;
  map.delete(key);
}
