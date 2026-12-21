export const TITLE_MAX_CHARS = 80;
export const TITLE_CONTEXT_MAX_CHARS = 8000;
export const TITLE_MESSAGE_MAX_CHARS = 2000;

const normalizeText = (value) =>
  String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .trim();

export function visibleTitleMessages(chatRecord) {
  const messages = [];
  for (const turn of chatRecord?.turns ?? []) {
    const names = Array.isArray(turn?.attachments)
      ? turn.attachments.map((name) => String(name ?? '').trim()).filter(Boolean)
      : [];
    const userText = normalizeText(turn?.text);
    const userMessage = names.length
      ? (userText ? `${userText}\n` : '') + `[Attachments: ${names.join(', ')}]`
      : userText;
    if (userMessage) messages.push({ role: 'USER', text: userMessage });
    for (const item of Array.isArray(turn?.items) ? turn.items : []) {
      if (item?.kind !== 'text' || typeof item.text !== 'string') continue;
      const text = normalizeText(item.text);
      if (text) messages.push({ role: 'ASSISTANT', text });
    }
  }
  return messages;
}

export function hasEnoughTitleContext(chatRecord) {
  return Boolean(
    chatRecord?.turns?.some(
      (turn) =>
        turn?.status === 'completed' &&
        Array.isArray(turn.items) &&
        turn.items.some(
          (item) => item?.kind === 'text' && typeof item.text === 'string' && item.text.trim().length > 0,
        ),
    ),
  );
}

export function hasTitleContext(chatRecord) {
  return visibleTitleMessages(chatRecord).length > 0;
}

export function buildTitleDigest(chatRecord) {
  const formatted = visibleTitleMessages(chatRecord).map(({ role, text }) => {
    const clipped =
      text.length <= TITLE_MESSAGE_MAX_CHARS ? text : text.slice(0, TITLE_MESSAGE_MAX_CHARS - 1).trimEnd() + '…';
    return `${role}:\n${clipped}`;
  });
  const joined = formatted.join('\n\n');
  if (joined.length <= TITLE_CONTEXT_MAX_CHARS) return joined;
  const prefix = '[Earlier conversation omitted]\n\n';
  const kept = [...formatted];
  while (kept.length > 0 && prefix.length + kept.join('\n\n').length > TITLE_CONTEXT_MAX_CHARS) {
    kept.shift();
  }
  return kept.length > 0 ? prefix + kept.join('\n\n') : '';
}

export function buildTitlePrompt(chatRecord) {
  return [
    'You name this coding chat for its sidebar title.',
    '',
    'Regenerate one concise, specific title that will still make sense weeks later.',
    '- Use 2 to 6 words and at most 80 characters, in sentence case.',
    '- Name the work or subject, not the chat process, tools, or model.',
    '- Use the same language as the conversation.',
    '- Do not use quotes, markdown, a "Title:" prefix, or trailing punctuation.',
    '- Return only the title on one line. Do not call tools or modify files.',
    '',
    `Current title: ${JSON.stringify(String(chatRecord?.title ?? ''))}`,
    '',
    'Conversation:',
    buildTitleDigest(chatRecord),
  ].join('\n');
}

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
