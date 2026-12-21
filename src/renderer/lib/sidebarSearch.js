export const SEARCH_HISTORY_KEY = 'golemcode:sidebar-search-history';
export const MAX_SEARCH_HISTORY = 8;
export const SEARCH_DEBOUNCE_MS = 120;

function cleanHistory(values) {
  const clean = [];
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const query = value.trim();
    if (!query || clean.includes(query)) continue;
    clean.push(query);
    if (clean.length >= MAX_SEARCH_HISTORY) break;
  }
  return clean;
}

export function parseSearchHistory(raw) {
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return cleanHistory(parsed);
}

export function rememberSearchQuery(history, query) {
  const base = Array.isArray(history) ? cleanHistory(history) : [];
  if (typeof query !== 'string') return base;
  const clean = query.trim();
  if (!clean) return base;
  return cleanHistory([clean, ...base.filter((entry) => entry !== clean)]);
}

export function resolveSearchResults(results, sidebarProjects) {
  const byChat = new Map();
  for (const entry of sidebarProjects ?? []) {
    const project = entry?.project;
    if (!project) continue;
    for (const chat of entry.chats ?? []) {
      if (chat?.id) byChat.set(chat.id, { chat, project });
    }
  }
  if (!Array.isArray(results)) return [];
  const rows = [];
  for (const result of results) {
    const match = byChat.get(result?.chatId);
    if (!match) continue;
    rows.push({
      chat: match.chat,
      project: match.project,
      matchType: result.matchType,
      snippet: result.snippet ?? null,
    });
  }
  return rows;
}

export function moveSearchHighlight(index, step, count) {
  if (!Number.isInteger(count) || count <= 0) return -1;
  if (index < 0) return step < 0 ? count - 1 : 0;
  return (index + step + count) % count;
}
