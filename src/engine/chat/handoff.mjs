export const HANDOFF_MAX_CHARS = 60_000;
export const HANDOFF_TOOL_CLIP = 2_000;
export const POKE_MAX_CHARS = 6_000;
export const POKE_RESULT_CLIP = 2_000;
export const HANDOFF_TASK_CLIP = 2_000;
export const POKE_TASK_CLIP = 800;
export const POKE_TOOLS_CLIP = 500;
const POKE_SUMMARY_TASK_CLIP = 1_000;
const POKE_SUMMARY_TOOLS_CLIP = 500;

const TAKEOVER_DIRECTIVE =
  'Continue this task in the main thread. Verify the workspace and tool state as needed. The agent has been stopped and will not continue.';
const HANDOFF_DIRECTIVE =
  'Use this context and output in the main thread. The agent remains available in the Agents card for reference. Continue any remaining work as appropriate.';
const POKE_DIRECTIVE =
  'Use this update in the main thread. Integrate the result or continue any remaining work; do not repeat completed work unless verification is needed.';

function cleanTitle(agent) {
  return String(agent?.title ?? '').trim() || '(no title)';
}

function cleanId(agent) {
  return String(agent?.id ?? '').trim() || 'unknown';
}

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

function modeLine(mode, status) {
  if (mode === 'takeover') return 'The user stopped this agent to take over its work in the main thread.';
  if (status === 'failed') {
    return 'This agent failed and is no longer running. Its context is being handed to the main thread for recovery.';
  }
  if (status === 'stopped' || status === 'interrupted') {
    return 'This agent was stopped and is no longer running. Its context is being handed to the main thread to continue.';
  }
  return 'This agent has finished and is no longer running. Its context is being handed to the main thread.';
}

function renderTurn(turn, index, taskLimit) {
  const lines = [
    `--- Turn ${index + 1} · ${turn?.status || 'unknown'} ---`,
    `Task: ${clip(turn?.text || '(no text)', taskLimit)}`,
  ];
  if (Array.isArray(turn?.attachments) && turn.attachments.length) {
    lines.push('Attachments: ' + turn.attachments.join(', '));
  }
  const items = turn?.items ?? [];
  const visible = items
    .filter((item) => item.kind === 'text' && typeof item.text === 'string' && item.text)
    .map((item) => item.text)
    .join('\n');
  lines.push('Progress:', visible || '(no visible output yet)');
  const followUps = items.filter((item) => item.kind === 'steer');
  if (followUps.length) {
    lines.push('Follow-ups:');
    for (const item of followUps) lines.push(`- ${item.status || 'pending'}: ${item.text || ''}`);
  }
  const tools = items.filter((item) => item.kind === 'tool');
  if (tools.length) {
    lines.push('Tools:');
    for (const tool of tools) {
      lines.push(`- ${tool.name || 'Tool'} [${tool.status || 'running'}]`);
      if (tool.input !== undefined) lines.push('  Input: ' + clip(tool.input, HANDOFF_TOOL_CLIP));
      if (tool.error) lines.push('  Error: ' + clip(tool.error, HANDOFF_TOOL_CLIP));
      else if (tool.output) lines.push('  Output: ' + clip(tool.output, HANDOFF_TOOL_CLIP));
    }
  }
  const requests = items.filter((item) => item.kind === 'permission' || item.kind === 'form');
  if (requests.length) {
    lines.push('Requests:');
    for (const item of requests) {
      if (item.kind === 'permission') {
        const resources =
          Array.isArray(item.resources) && item.resources.length ? ` (${item.resources.join(', ')})` : '';
        lines.push(`- Permission request [${item.status || 'pending'}]: ${item.name || 'approval'}${resources}`);
      } else {
        lines.push(`- Question [${item.status || 'pending'}]: ${item.name || 'Question'}`);
      }
    }
  }
  return lines.join('\n');
}

export function buildAgentHandoff(agent, { mode = 'handoff', status = 'idle', maxChars = HANDOFF_MAX_CHARS } = {}) {
  const title = cleanTitle(agent);
  const header = `Handoff from GolemCode agent "${title}" (agent ID: ${cleanId(agent)}).`;
  const turns = Array.isArray(agent?.turns) ? agent.turns : [];
  const taskLimit = Math.max(80, Math.min(HANDOFF_TASK_CLIP, Math.floor(maxChars / 10)));
  const sections = turns.map((turn, index) => renderTurn(turn, index, taskLimit));
  const original = `Original task:\n${clip(turns[0]?.text || '(no text)', taskLimit)}`;
  const directive = mode === 'takeover' ? TAKEOVER_DIRECTIVE : HANDOFF_DIRECTIVE;
  const open = [header, modeLine(mode, status), original, 'Agent context:'].join('\n\n');
  const full = [open, ...sections, directive].join('\n\n');
  if (full.length <= maxChars) return full;

  const latest = sections.at(-1) ?? '';
  const omitted = sections.slice(0, -1).reduce((total, section) => total + section.length + 2, 0);
  const marker = omitted ? `… earlier context omitted (${omitted} chars) …` : '';
  const fixed = [open, marker, directive].filter(Boolean).join('\n\n');
  const available = maxChars - fixed.length - 4;
  if (!latest || available <= 1) {
    const core = [header, modeLine(mode, status)].join('\n\n');
    const room = maxChars - core.length - directive.length - 4;
    if (room <= 0) return [core, directive].join('\n\n').slice(0, maxChars);
    const label = 'Original task:\n';
    const clippedOriginal = clip(turns[0]?.text || '(no text)', Math.max(1, room - label.length));
    return [core, label + clippedOriginal, directive].join('\n\n').slice(0, maxChars);
  }
  const latestPart = latest.length > available ? latest.slice(0, available - 1) + '…' : latest;
  return [open, marker, latestPart, directive].filter(Boolean).join('\n\n').slice(0, maxChars);
}

export function agentHandoffPrompt(agent, { mode = 'handoff', status = 'idle' } = {}) {
  const title = cleanTitle(agent);
  if (mode === 'takeover') return `Take over from agent "${title}".`;
  if (status === 'failed') return `Agent "${title}" failed. Review its handoff and recover the work.`;
  if (status === 'stopped' || status === 'interrupted') {
    return `Agent "${title}" stopped. Review its handoff and continue the work.`;
  }
  return `Agent "${title}" has finished. Review and continue from its handoff.`;
}

function collectAgentPokeData(agent) {
  const turns = Array.isArray(agent?.turns) ? agent.turns : [];
  const firstTask = turns[0]?.text || '(no text)';
  const latestTask = turns.at(-1)?.text || '(no text)';
  let result = '';
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const visible = (turns[index]?.items ?? [])
      .filter((item) => item.kind === 'text' && typeof item.text === 'string' && item.text)
      .map((item) => item.text)
      .join('\n')
      .trim();
    if (visible) {
      result = visible;
      break;
    }
  }
  const tools = [];
  const failed = new Set();
  for (const turn of turns) {
    for (const item of turn?.items ?? []) {
      if (item.kind !== 'tool') continue;
      const name = item.name || 'Tool';
      if (!tools.includes(name)) tools.push(name);
      if (item.status === 'failed') failed.add(name);
    }
  }
  return { firstTask, latestTask, result, tools, failed };
}

export function buildAgentPoke(agent) {
  const title = cleanTitle(agent);
  const { firstTask, latestTask, result, tools, failed } = collectAgentPokeData(agent);
  const lines = [
    `Background agent poke from "${title}" (agent ID: ${cleanId(agent)}).`,
    'The agent finished in the background and remains available in the Agents card (not deleted).',
    '',
    'Original task:',
    clip(firstTask, POKE_TASK_CLIP),
    '',
    'Latest task:',
    clip(latestTask, POKE_TASK_CLIP),
    '',
    'What it did:',
    result ? clip(result, POKE_RESULT_CLIP) : '(no visible output)',
  ];
  if (tools.length) {
    const toolLine = clip(
      tools.map((name) => (failed.has(name) ? `${name} (failed)` : name)).join(', '),
      POKE_TOOLS_CLIP,
    );
    lines.push('', 'Tools used: ' + toolLine);
  }
  lines.push('', POKE_DIRECTIVE);
  const text = lines.join('\n');
  if (text.length <= POKE_MAX_CHARS) return text;
  const tail = `\n\n${POKE_DIRECTIVE}`;
  return text.slice(0, POKE_MAX_CHARS - tail.length - 1) + '…' + tail;
}

export function buildAgentPokeSummary(agent) {
  const { firstTask, latestTask, result, tools, failed } = collectAgentPokeData(agent);
  const lines = [`**Original task:** ${clip(firstTask, POKE_SUMMARY_TASK_CLIP)}`];
  if (latestTask !== firstTask) {
    lines.push('', `**Latest task:** ${clip(latestTask, POKE_SUMMARY_TASK_CLIP)}`);
  }
  lines.push('', `**What it did:** ${result ? clip(result, POKE_RESULT_CLIP) : '_(no visible output)_'}`);
  if (tools.length) {
    const toolList = tools.map((name) => (failed.has(name) ? `\`${name}\` (failed)` : `\`${name}\``)).join(', ');
    lines.push('', `**Tools used:** ${clip(toolList, POKE_SUMMARY_TOOLS_CLIP)}`);
  }
  return lines.join('\n').slice(0, POKE_MAX_CHARS);
}

export function agentPokePrompt(agent) {
  return `Agent "${cleanTitle(agent)}" finished in the background.`;
}

export const AGENT_COMPLETION_MAX_CHARS = 16_000;
const COMPLETION_RESULT_CLIP = 12_000;

export function agentCompletionPrompt(agent, { status = 'idle' } = {}) {
  return `Delegated agent "${cleanTitle(agent)}" finished with status ${status}. Review its result in the main thread.`;
}

export function buildAgentCompletion(agent, { status = 'idle', maxChars = AGENT_COMPLETION_MAX_CHARS } = {}) {
  const title = cleanTitle(agent);
  const id = cleanId(agent);
  const { firstTask, latestTask, result, tools, failed } = collectAgentPokeData(agent);
  const lines = [
    `Delegated agent "${title}" (agent ID: ${id}) finished with status ${status}.`,
    'The agent ran in the background and remains available in the Agents card (not deleted).',
    '',
    'Original task:',
    clip(firstTask, POKE_TASK_CLIP),
  ];
  if (latestTask !== firstTask) lines.push('', 'Latest task:', clip(latestTask, POKE_TASK_CLIP));
  lines.push('', 'What it did:', result ? clip(result, COMPLETION_RESULT_CLIP) : '(no visible output)');
  const latest = agent?.turns?.at(-1);
  const error = typeof latest?.error === 'string' && latest.error.trim() ? latest.error.trim() : '';
  if (error) lines.push('', 'Error:', clip(error, POKE_TASK_CLIP));
  if (tools.length) {
    const toolLine = clip(
      tools.map((name) => (failed.has(name) ? `${name} (failed)` : name)).join(', '),
      POKE_TOOLS_CLIP,
    );
    lines.push('', 'Tools used: ' + toolLine);
  }
  const closing = `Use agent_status with agentId "${id}" to inspect the full latest result if you need more detail, then continue any remaining work in the main thread.`;
  lines.push('', closing);
  const text = lines.join('\n');
  if (text.length <= maxChars) return text;
  const tail = `\n\n${closing}`;
  if (maxChars <= tail.length) return text.slice(0, Math.max(0, maxChars));
  return text.slice(0, maxChars - tail.length - 1) + '…' + tail;
}
