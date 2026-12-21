import { agentsForRoot, agentSummary } from './agents.mjs';
import { hasSessionSummaryContext } from './summary.mjs';
import { hasTitleContext } from './titles.mjs';

const PREVIEW_ITEMS = 5;
const PREVIEW_TEXT_CLIP = 280;
const PREVIEW_TASK_CLIP = 160;

function clip(value, limit) {
  const text = String(value ?? '').trim();
  return text.length > limit ? text.slice(0, limit) + '…' : text;
}

function activityFor(turn) {
  const entries = [];
  for (const item of turn?.items ?? []) {
    if (item.kind === 'text' && item.text?.trim()) {
      entries.push({ kind: 'text', text: clip(item.text, PREVIEW_TEXT_CLIP) });
    } else if (item.kind === 'tool') {
      entries.push({ kind: 'tool', name: item.name || 'Tool', status: item.status || 'running' });
    } else if (item.kind === 'steer') {
      entries.push({
        kind: 'steer',
        text: clip(item.text, PREVIEW_TEXT_CLIP),
        status: item.status || 'pending',
      });
    } else if (item.kind === 'permission') {
      entries.push({ kind: 'permission', name: item.name || 'approval', status: item.status || 'pending' });
    } else if (item.kind === 'form') {
      entries.push({ kind: 'form', name: item.name || 'Question', status: item.status || 'pending' });
    } else if (item.kind === 'compaction') {
      entries.push({ kind: 'compaction', source: item.source || 'automatic', status: item.status || 'completed' });
    } else if (item.kind === 'agent-poke') {
      entries.push({ kind: 'agent-poke', title: item.title || 'Agent', status: item.status || 'completed' });
    }
  }
  return entries.slice(-PREVIEW_ITEMS);
}

export function workspaceThread(chat, record, isDraft = false) {
  const run = chat.runs?.get(record.id);
  const resuming = Boolean(chat.resumePendingFor?.(record));
  const latest = record.turns?.at(-1);
  const pending = Boolean(
    latest?.items?.some((item) => (item.kind === 'form' || item.kind === 'permission') && item.status === 'pending'),
  );
  const compacting = run?.kind === 'compaction' || chat.compactionOf?.(record)?.status === 'running';
  let status = 'idle';
  if (resuming) status = 'resuming';
  else if (run && compacting) status = 'compacting';
  else if (run && pending) status = 'waiting';
  else if (run) status = 'running';
  else if (pending && latest?.status === 'running') status = 'waiting';
  else if (latest?.status === 'failed') status = 'failed';
  else if (latest?.status === 'stopped' || latest?.status === 'interrupted') status = 'stopped';
  else if (latest?.status === 'running') status = 'running';
  else if (isDraft && !latest) status = 'draft';
  const agentSummaries = agentsForRoot(chat, record.id).map((agent) => agentSummary(chat, agent));
  return {
    id: record.id,
    projectId: record.projectId,
    title: record.title,
    updated: record.updated ?? 0,
    created: record.created ?? 0,
    isDraft,
    busy: Boolean(run || resuming),
    status,
    compaction: status === 'compacting',
    queueLength: record.queue?.length ?? 0,
    queueHeld: Boolean(record.queueHeld),
    task: clip(latest?.text || '', PREVIEW_TASK_CLIP),
    summary: typeof record.summary === 'string' ? record.summary : '',
    summaryUpdated: record.summaryUpdated ?? null,
    selection: record.selection ?? null,
    summaryRegenerating: Boolean(
      chat.summaryRegenerations?.has?.(record.id) || chat.nodeUpdates?.has?.(record.id),
    ),
    titleRegenerating: Boolean(chat.titleRegenerations?.has?.(record.id) || chat.nodeUpdates?.has?.(record.id)),
    summaryHasContext: hasSessionSummaryContext(record, { agents: agentSummaries }),
    titleHasContext: hasTitleContext(record),
    changes: chat.workspaceChanges?.(record) ?? { files: 0, additions: 0, deletions: 0 },
    activity: activityFor(latest),
    agents: agentSummaries,
  };
}

export function workspaceSnapshot(chat) {
  const projectId = chat.currentProjectId;
  const records = (chat.records ?? []).filter((record) => record.projectId === projectId);
  const threads = records.map((record) => workspaceThread(chat, record, false));
  const seen = new Set(threads.map((thread) => thread.id));
  if (records.length === 0) {
    const draft = chat.projectDrafts?.get(projectId);
    if (draft && !seen.has(draft.id)) {
      threads.push(workspaceThread(chat, draft, true));
      seen.add(draft.id);
    }
    const current = chat.current;
    if (current?.projectId === projectId && !seen.has(current.id)) {
      const isDraft = !records.some((record) => record.id === current.id);
      threads.push(workspaceThread(chat, current, isDraft));
    }
  }
  return { projectId, threads };
}
