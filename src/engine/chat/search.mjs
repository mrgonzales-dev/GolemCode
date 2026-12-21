export const MAX_SEARCH_RESULTS = 50;
export const MAX_SEARCH_QUERY_LENGTH = 256;

const SNIPPET_LENGTH = 120;
const SNIPPET_LEAD = 40;

const fold = (value) =>
  String(value ?? '')
    .normalize('NFC')
    .toLowerCase();

function queryWords(query) {
  if (typeof query !== 'string') return [];
  const folded = fold(query.slice(0, MAX_SEARCH_QUERY_LENGTH)).trim();
  if (!folded) return [];
  return [...new Set(folded.split(/\s+/).filter(Boolean))];
}

function includesEvery(text, words) {
  return words.every((word) => text.includes(word));
}

function messageBodies(record) {
  const bodies = [];
  for (const turn of [...(record.turns ?? [])].reverse()) {
    for (const item of [...(turn.items ?? [])].reverse()) {
      if ((item.kind === 'text' || item.kind === 'steer') && typeof item.text === 'string') {
        bodies.push(item.text);
      }
    }
    if (typeof turn.text === 'string') bodies.push(turn.text);
  }
  return bodies;
}

function excerpt(body, words) {
  const collapsed = body.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  const folded = fold(collapsed);
  let index = folded.indexOf(words[0]);
  if (index < 0) {
    for (const word of words.slice(1)) {
      const found = folded.indexOf(word);
      if (found >= 0 && (index < 0 || found < index)) index = found;
    }
  }
  if (index < 0) index = 0;
  const start = Math.max(0, index - SNIPPET_LEAD);
  const end = Math.min(collapsed.length, start + SNIPPET_LENGTH);
  return (start > 0 ? '…' : '') + collapsed.slice(start, end) + (end < collapsed.length ? '…' : '');
}

const matchTypeTier = { title: 0, project: 1, content: 2 };

export function searchChats({ records = [], projects = [] } = {}, { query = '', projectIds = [] } = {}) {
  const words = queryWords(query);
  if (words.length === 0) return [];
  const projectById = new Map((projects ?? []).map((project) => [project.id, project]));
  const scope = Array.isArray(projectIds) && projectIds.length > 0 ? new Set(projectIds) : null;
  const results = [];

  for (const record of records ?? []) {
    const project = projectById.get(record?.projectId);
    if (!project) continue;
    if (scope && !scope.has(project.id)) continue;

    const title = String(record.title ?? 'New chat');
    const projectTitle = String(project.title ?? '');
    const foldedTitle = fold(title);
    let matchType = null;
    let snippet = null;

    if (includesEvery(foldedTitle, words)) {
      matchType = 'title';
    } else if (includesEvery(foldedTitle + '\n' + fold(projectTitle), words)) {
      matchType = 'project';
    } else {
      for (const body of messageBodies(record)) {
        if (!includesEvery(fold(body), words)) continue;
        matchType = 'content';
        snippet = excerpt(body, words);
        break;
      }
    }
    if (!matchType) continue;

    results.push({
      chatId: record.id,
      projectId: project.id,
      projectTitle,
      title,
      created: record.created ?? record.updated ?? 0,
      updated: record.updated ?? 0,
      matchType,
      snippet,
    });
  }

  results.sort(
    (left, right) =>
      matchTypeTier[left.matchType] - matchTypeTier[right.matchType] ||
      right.updated - left.updated ||
      String(left.title).localeCompare(String(right.title)) ||
      String(left.chatId).localeCompare(String(right.chatId)),
  );
  return results.slice(0, MAX_SEARCH_RESULTS);
}
