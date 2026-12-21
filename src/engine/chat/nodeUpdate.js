import { buildSessionSummaryContext, sanitizeSessionSummary } from './summary.mjs';
import { sanitizeGeneratedTitle } from './titles.mjs';

export const NODE_UPDATE_PROMPT =
  'Update this workspace node title and summary from the thread context below. Return only strict JSON with exactly two string fields: {"title":"...","summary":"..."}.';

export function buildNodeUpdatePrompt(chatRecord, options = {}) {
  return [
    NODE_UPDATE_PROMPT,
    '',
    'Rules:',
    '- Title: write a fresh, specific title for the latest thread state that is different from the current title in the context header.',
    '- Title: 2 to 6 words, at most 80 characters, sentence case, same language as the conversation.',
    '- Title: no quotes, markdown, "Title:" prefix, or trailing punctuation.',
    '- Summary: one to five sentences, same language as the conversation.',
    '- Use only the thread context below. Do not call tools or modify files.',
    '- Return only the JSON object on one line, with no markdown fences or extra text.',
    '',
    'Thread context:',
    buildSessionSummaryContext(chatRecord, options),
  ].join('\n');
}

export function parseNodeUpdate(raw) {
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
  if (typeof parsed.title !== 'string' || typeof parsed.summary !== 'string') return null;
  const title = sanitizeGeneratedTitle(parsed.title);
  const summary = sanitizeSessionSummary(parsed.summary);
  if (!title || !summary) return null;
  return { title, summary };
}
