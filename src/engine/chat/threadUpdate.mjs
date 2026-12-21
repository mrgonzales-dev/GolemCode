import { buildSessionSummaryContext, sanitizeSessionSummary } from './summary.mjs';
import { sanitizeGeneratedTitle } from './titles.mjs';

export const THREAD_UPDATE_PROMPT =
  'Update this thread summary and title from the thread context below. Write the summary first, then write the title from that summary. Return only strict JSON with exactly two string fields: {"summary":"...","title":"..."}.';

export function buildThreadUpdatePrompt(chatRecord, { agents = [], status } = {}) {
  return [
    THREAD_UPDATE_PROMPT,
    '',
    'Rules:',
    '- Summary: one to five sentences describing what the user is doing in this thread, same language as the conversation.',
    '- Title: derive it from the summary you just wrote. Use 2 to 6 words and at most 80 characters, in sentence case.',
    '- Title: name the work or subject, not the chat process, tools, or model.',
    '- Title: use the same language as the conversation.',
    '- Title: do not use quotes, markdown, a "Title:" prefix, or trailing punctuation.',
    '- Use only the thread context below. Do not call tools or modify files.',
    '- Return only the JSON object on one line, with no markdown fences or extra text.',
    '',
    'Thread context:',
    buildSessionSummaryContext(chatRecord, { agents, status }),
  ].join('\n');
}

export function parseThreadUpdate(raw) {
  if (typeof raw !== 'string') return null;
  let text = raw.trim();
  if (!text) return null;
  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```\s*$/i.exec(text);
  if (fenced) text = fenced[1].trim();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (typeof parsed.summary !== 'string' || typeof parsed.title !== 'string') return null;
  const summary = sanitizeSessionSummary(parsed.summary);
  const title = sanitizeGeneratedTitle(parsed.title);
  if (!summary || !title) return null;
  return { summary, title };
}
