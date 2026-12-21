export const SESSION_SUMMARY_PROMPT = 'What is the user doing here? Summarize it in one to five sentences only.';
export const SUMMARY_IDLE_DELAY_MS = 60_000;
export const SUMMARY_CONTEXT_MAX_CHARS = 12_000;
export const SUMMARY_MAX_CHARS = 2_000;

const ORIGINAL_REQUEST_CLIP = 1_200;
const ASSISTANT_CLIP = 2_400;
const TOOL_CLIP = 800;
const TOOL_LIMIT = 8;
const STEER_CLIP = 600;
const REQUEST_CLIP = 400;
const TURN_BLOCK_MAX_CHARS = 3_000;

function clip(value, limit) {
  if (value === undefined || value === null) return '';
  let text;
  if (typeof value === 'string') text = value;
  else {
    try {
      text = JSON.stringify(value);
    } catch {
      text = String(value);
    }
  }
  return text.length > limit ? text.slice(0, limit) + '…' : text;
}

const cleanText = (value) => (typeof value === 'string' ? value.trim() : '');

function visibleAssistantText(turn) {
  return (turn?.items ?? [])
    .filter((item) => item?.kind === 'text' && typeof item.text === 'string' && item.text.trim())
    .map((item) => item.text.trim())
    .join('\n\n');
}

function turnHasContext(turn) {
  if (!turn) return false;
  if (cleanText(turn.text)) return true;
  if (Array.isArray(turn.attachments) && turn.attachments.length > 0) return true;
  return (turn.items ?? []).some((item) => {
    if (!item || item.kind === 'reasoning' || item.kind === 'compaction') return false;
    if (item.kind === 'text') return Boolean(cleanText(item.text));
    return Boolean(item.kind);
  });
}

export function hasSessionSummaryContext(chatRecord, { agents = [] } = {}) {
  const turns = Array.isArray(chatRecord?.turns) ? chatRecord.turns : [];
  return (
    turns.some(turnHasContext) ||
    (Array.isArray(chatRecord?.queue) && chatRecord.queue.length > 0) ||
    (Array.isArray(agents) && agents.length > 0)
  );
}

export function hasCompletedSummaryContext(chatRecord) {
  const turns = Array.isArray(chatRecord?.turns) ? chatRecord.turns : [];
  return turns.some((turn) => turn?.status === 'completed' && Boolean(visibleAssistantText(turn)));
}

function deriveStatus(chatRecord) {
  const latest = chatRecord?.turns?.at(-1);
  if (!latest) return 'idle';
  if (latest.status === 'running') return 'running';
  if (latest.status === 'failed') return 'failed';
  if (latest.status === 'stopped' || latest.status === 'interrupted') return 'stopped';
  return 'idle';
}

function renderTools(turn) {
  const tools = (turn?.items ?? []).filter((item) => item?.kind === 'tool');
  if (!tools.length) return [];
  const kept = tools.slice(-TOOL_LIMIT);
  const lines = [];
  if (tools.length > kept.length) lines.push(`- … ${tools.length - kept.length} earlier tool call(s) omitted`);
  for (const tool of kept) {
    lines.push(`- ${tool.name || 'Tool'} [${tool.status || 'running'}]`);
    if (tool.input !== undefined) lines.push('  Input: ' + clip(tool.input, TOOL_CLIP));
    if (tool.error) lines.push('  Error: ' + clip(tool.error, TOOL_CLIP));
    else if (tool.output) lines.push('  Output: ' + clip(tool.output, TOOL_CLIP));
  }
  return ['Tools:', ...lines];
}

function renderSteers(turn) {
  const steers = (turn?.items ?? []).filter((item) => item?.kind === 'steer');
  if (!steers.length) return [];
  return [
    'Follow-ups:',
    ...steers.map((item) => `- [${item.status || 'pending'}] ${clip(item.text || '', STEER_CLIP)}`),
  ];
}

function renderRequests(turn) {
  const requests = (turn?.items ?? []).filter((item) => item?.kind === 'permission' || item?.kind === 'form');
  if (!requests.length) return [];
  return requests.map((item) => {
    if (item.kind === 'permission') {
      const resources =
        Array.isArray(item.resources) && item.resources.length
          ? ` (${clip(item.resources.join(', '), REQUEST_CLIP)})`
          : '';
      return `- Permission request [${item.status || 'pending'}]: ${clip(item.name || 'approval', REQUEST_CLIP)}${resources}`;
    }
    return `- Question [${item.status || 'pending'}]: ${clip(item.name || item.title || 'Question', REQUEST_CLIP)}`;
  });
}

function renderAgentNotes(turn) {
  const notes = (turn?.items ?? []).filter((item) => item?.kind === 'agent-poke');
  if (!notes.length) return [];
  return ['Agent updates:', ...notes.map((item) => `- ${clip(item.title || 'Agent', REQUEST_CLIP)}`)];
}

function renderTurnBlock(turn, index, total) {
  const lines = [`--- Turn ${index + 1}/${total} · ${turn?.status || 'unknown'} ---`];
  lines.push('User: ' + clip(turn?.text || '(no text)', ORIGINAL_REQUEST_CLIP));
  if (Array.isArray(turn?.attachments) && turn.attachments.length) {
    lines.push('Attachments: ' + turn.attachments.join(', '));
  }
  const assistant = visibleAssistantText(turn);
  if (assistant) lines.push('Assistant:', clip(assistant, ASSISTANT_CLIP));
  const sections = [...renderTools(turn), ...renderSteers(turn), ...renderRequests(turn), ...renderAgentNotes(turn)];
  if (sections.length) lines.push(...sections);
  return clip(lines.join('\n'), TURN_BLOCK_MAX_CHARS);
}

function originalRequestBlock(chatRecord) {
  const turns = Array.isArray(chatRecord?.turns) ? chatRecord.turns : [];
  const first = turns.find(
    (turn) => cleanText(turn?.text) || (Array.isArray(turn?.attachments) && turn.attachments.length),
  );
  if (!first) return '';
  const lines = ['Original request:', clip(first.text || '(no text)', ORIGINAL_REQUEST_CLIP)];
  if (Array.isArray(first.attachments) && first.attachments.length) {
    lines.push('Attachments: ' + first.attachments.join(', '));
  }
  return lines.join('\n');
}

function agentsBlock(agents) {
  if (!Array.isArray(agents) || agents.length === 0) return '';
  const lines = ['Background agents:'];
  for (const agent of agents.slice(0, 20)) {
    lines.push(`- ${clip(agent?.title || 'Agent', 120)} [${agent?.status || (agent?.busy ? 'running' : 'idle')}]`);
  }
  if (agents.length > 20) lines.push(`- … ${agents.length - 20} more`);
  return lines.join('\n');
}

function queueBlock(chatRecord) {
  const queue = Array.isArray(chatRecord?.queue) ? chatRecord.queue : [];
  if (!queue.length) return '';
  const lines = [`Queued messages${chatRecord?.queueHeld ? ' (held)' : ''}:`];
  for (const entry of queue.slice(0, 10)) {
    lines.push(`- ${clip(entry?.text || '(attachment only)', 400)}`);
  }
  if (queue.length > 10) lines.push(`- … ${queue.length - 10} more`);
  return lines.join('\n');
}

export function buildSessionSummaryContext(chatRecord, { agents = [], status } = {}) {
  const turns = Array.isArray(chatRecord?.turns) ? chatRecord.turns : [];
  const header = [
    `Thread: ${clip(cleanText(chatRecord?.title) || 'New chat', 160)}`,
    `Status: ${status || deriveStatus(chatRecord)}`,
    `Turns: ${turns.length}`,
  ].join('\n');
  const fixedParts = [header, originalRequestBlock(chatRecord), agentsBlock(agents), queueBlock(chatRecord)].filter(
    Boolean,
  );
  const fixed = fixedParts.join('\n\n');
  if (turns.length === 0) return fixed.slice(0, SUMMARY_CONTEXT_MAX_CHARS);

  const blocks = turns.map((turn, index) => ({ index, text: renderTurnBlock(turn, index, turns.length) }));
  const marker = '… earlier turns omitted …';
  const kept = [];
  let used = fixed.length;
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index];
    const addition = block.text.length + (kept.length ? 2 : 0) + (fixedParts.length ? 2 : 0);
    const markerCost = index > 0 ? marker.length + 2 : 0;
    if (kept.length > 0 && used + addition + markerCost > SUMMARY_CONTEXT_MAX_CHARS) break;
    kept.unshift(block.text);
    used += addition;
  }
  const omitted = kept.length < blocks.length;
  const parts = [...fixedParts];
  if (omitted) parts.push(marker);
  parts.push(...kept);
  const full = parts.join('\n\n');
  return full.length <= SUMMARY_CONTEXT_MAX_CHARS ? full : full.slice(0, SUMMARY_CONTEXT_MAX_CHARS - 1).trimEnd() + '…';
}

export function buildSessionSummaryPrompt(chatRecord, options = {}) {
  const context = buildSessionSummaryContext(chatRecord, options);
  return [
    SESSION_SUMMARY_PROMPT,
    '',
    'Thread context:',
    context,
    '',
    'Use only the thread context above. Do not call tools or modify files. Return only the summary, in one to five sentences.',
  ].join('\n');
}

export function sanitizeSessionSummary(raw) {
  if (typeof raw !== 'string') return null;
  let text = raw.replace(/\r\n?/g, '\n').trim();
  if (!text) return null;
  text = text.replace(/^```[^\n]*\n?/, '').replace(/\n?```\s*$/, '');
  text = text.replace(/^(?:Summary|What am I doing here)\s*:\s*/i, '');
  text = text.replace(/\n{3,}/g, '\n\n').trim();
  if (!text) return null;
  if (text.length > SUMMARY_MAX_CHARS) {
    text = text.slice(0, SUMMARY_MAX_CHARS - 1).trimEnd() + '…';
  }
  return text || null;
}
