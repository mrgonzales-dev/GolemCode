import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, Bot, CircleAlert, Plus, X } from 'lucide-react';
import { BrailleSpinner } from './BrailleSpinner.jsx';
import { IconButton } from './IconButton.jsx';

const STATUS_LABELS = {
  running: 'Running',
  waiting: 'Waiting',
  resuming: 'Resuming',
  compacting: 'Compacting',
  idle: 'Idle',
  stopped: 'Stopped',
  failed: 'Failed',
  draft: 'New thread',
};

const ACTIVE_STATUSES = new Set(['running', 'waiting', 'resuming', 'compacting']);

function StatusGlyph({ status }) {
  if (ACTIVE_STATUSES.has(status)) return <BrailleSpinner />;
  return <span className={'workspace-dot status-' + status} aria-hidden="true" />;
}

function TaleRow({ entry }) {
  if (entry.kind === 'text') {
    return <span className="workspace-tale-row kind-text">{entry.text}</span>;
  }
  if (entry.kind === 'tool') {
    return (
      <span className="workspace-tale-row kind-tool">
        <span className="workspace-tale-label">{entry.name}</span>
        <span className={'workspace-tale-state' + (entry.status === 'running' ? ' shimmer-text' : '')}>
          {entry.status}
        </span>
      </span>
    );
  }
  if (entry.kind === 'steer') {
    return (
      <span className="workspace-tale-row kind-steer">
        <span className="workspace-tale-label">Steer</span>
        <span className="workspace-tale-text">{entry.text}</span>
      </span>
    );
  }
  if (entry.kind === 'permission') {
    return (
      <span className="workspace-tale-row kind-attention">
        <span className="workspace-tale-label">Approval</span>
        <span className="workspace-tale-text">{entry.name}</span>
        <span className="workspace-tale-state">{entry.status}</span>
      </span>
    );
  }
  if (entry.kind === 'form') {
    return (
      <span className="workspace-tale-row kind-attention">
        <span className="workspace-tale-label">Question</span>
        <span className="workspace-tale-text">{entry.name}</span>
        <span className="workspace-tale-state">{entry.status}</span>
      </span>
    );
  }
  if (entry.kind === 'compaction') {
    return (
      <span className="workspace-tale-row kind-compaction">
        {entry.status === 'running' ? 'Compacting context…' : 'Context compacted'}
      </span>
    );
  }
  if (entry.kind === 'agent-poke') {
    return (
      <span className="workspace-tale-row kind-agent">
        <span className="workspace-tale-label">Agent poke</span>
        <span className="workspace-tale-text">{entry.title}</span>
      </span>
    );
  }
  return null;
}

export function WorkspaceView({
  projectTitle,
  threads,
  currentId,
  modelName,
  error,
  onDismissError,
  onOpenThread,
  onCreateThread,
}) {
  const [composerOpen, setComposerOpen] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const inputRef = useRef(null);
  const gridRef = useRef(null);
  const threadIds = threads.map((thread) => thread.id).join('|');
  const activeCount = threads.filter((thread) => ACTIVE_STATUSES.has(thread.status)).length;

  useEffect(() => {
    if (composerOpen) inputRef.current?.focus();
  }, [composerOpen]);

  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return undefined;
    const updateConnectors = () => {
      const gridTop = grid.getBoundingClientRect().top;
      for (const shell of grid.querySelectorAll('.workspace-card-shell')) {
        const height = Math.max(18, Math.round(shell.getBoundingClientRect().top - gridTop + 18));
        shell.style.setProperty('--connector-height', `${height}px`);
      }
    };
    updateConnectors();
    const observer = new ResizeObserver(updateConnectors);
    observer.observe(grid);
    return () => observer.disconnect();
  }, [threadIds]);

  function openComposer() {
    setCreateError('');
    setComposerOpen(true);
  }

  function closeComposer() {
    if (creating) return;
    setCreateError('');
    setComposerOpen(false);
  }

  async function submitPrompt(event) {
    event.preventDefault();
    const text = prompt.trim();
    if (!text || creating) return;
    setCreating(true);
    setCreateError('');
    try {
      await onCreateThread(text);
      setPrompt('');
      setComposerOpen(false);
    } catch (reason) {
      setCreateError(reason?.message || 'Could not create thread.');
    } finally {
      setCreating(false);
    }
  }

  return (
    <section className="workspace-view" aria-label="Workspace overview">
      {error && (
        <div className="notice workspace-notice" role="alert">
          <CircleAlert size={15} />
          <span>{error}</span>
          {onDismissError && (
            <IconButton label="Dismiss notice" onClick={onDismissError}>
              <X size={14} />
            </IconButton>
          )}
        </div>
      )}
      <div className="workspace-project-node">
        <span className="workspace-project-eyebrow">Workspace</span>
        <h1 className="workspace-project-title">{projectTitle}</h1>
        <span className="workspace-project-meta">
          {threads.length} {threads.length === 1 ? 'thread' : 'threads'}
          {activeCount > 0 ? ` · ${activeCount} active` : ''}
        </span>
        <button
          type="button"
          className="workspace-new-button"
          aria-expanded={composerOpen}
          onClick={composerOpen ? closeComposer : openComposer}
        >
          <Plus size={13} aria-hidden="true" />
          New thread
        </button>
      </div>

      {composerOpen && (
        <form className="workspace-new-thread" onSubmit={submitPrompt}>
          <textarea
            ref={inputRef}
            rows={2}
            maxLength={64000}
            value={prompt}
            placeholder="What should this thread do?"
            aria-label="New thread prompt"
            disabled={creating}
            onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closeComposer();
                return;
              }
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void submitPrompt(event);
              }
            }}
          />
          {createError && (
            <span className="workspace-new-error" role="alert">
              {createError}
            </span>
          )}
          <div className="workspace-new-actions">
            <span className="workspace-new-hint">
              {modelName ? `Starts in ${projectTitle} · ${modelName}` : `Starts in ${projectTitle}`}
            </span>
            <button type="button" className="workspace-cancel-button" disabled={creating} onClick={closeComposer}>
              Cancel
            </button>
            <button type="submit" className="workspace-start-button" disabled={creating || !prompt.trim()}>
              {creating ? 'Starting…' : 'Start thread'}
              <ArrowUp size={14} aria-hidden="true" />
            </button>
          </div>
        </form>
      )}

      <div className="workspace-branch" aria-hidden="true">
        <span className="workspace-stem" />
        <span className="workspace-rail" />
      </div>

      {threads.length > 0 ? (
        <div className="workspace-thread-grid" ref={gridRef}>
          {threads.map((thread) => {
            const title = thread.title || (thread.isDraft ? 'New thread' : 'Untitled thread');
            const label = STATUS_LABELS[thread.status] || 'Idle';
            const runningAgents = thread.agents.filter((agent) => agent.busy).length;
            const agentTitle = thread.agents.length
              ? thread.agents.map((agent) => `${agent.title} — ${agent.busy ? 'Running' : agent.status}`).join('\n')
              : undefined;
            return (
              <div key={thread.id} className="workspace-card-shell">
                <button
                  type="button"
                  className={
                    'workspace-card' +
                    (thread.id === currentId ? ' current' : '') +
                    (ACTIVE_STATUSES.has(thread.status) ? ' active' : '')
                  }
                  aria-label={`Open thread: ${title}`}
                  onClick={() => void onOpenThread(thread.id)}
                >
                  <span className="workspace-card-head">
                    <span className="workspace-card-glyph">
                      <StatusGlyph status={thread.status} />
                    </span>
                    <span className="workspace-card-title">{title}</span>
                    {thread.agents.length > 0 && (
                      <span className="workspace-card-agents" title={agentTitle}>
                        <Bot size={11} aria-hidden="true" />
                        {thread.agents.length}
                        {runningAgents > 0 && <span className="workspace-card-agent-running">{runningAgents}</span>}
                      </span>
                    )}
                  </span>
                  {thread.task && <span className="workspace-card-task">{thread.task}</span>}
                  <span className="workspace-card-tale">
                    {thread.activity.length > 0 ? (
                      thread.activity.map((entry, index) => <TaleRow key={index} entry={entry} />)
                    ) : (
                      <span className="workspace-card-empty">
                        {thread.status === 'draft'
                          ? 'No prompt yet. Open to start.'
                          : thread.busy
                            ? 'Working…'
                            : 'No visible activity yet.'}
                      </span>
                    )}
                  </span>
                  <span className="workspace-card-foot">
                    <span className={'workspace-card-status status-' + thread.status}>{label}</span>
                    {thread.queueLength > 0 && <span className="workspace-card-meta">{thread.queueLength} queued</span>}
                    {thread.compaction && <span className="workspace-card-meta">compacting</span>}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="workspace-empty">
          <span>No threads in this project yet.</span>
          <button type="button" className="workspace-new-button" onClick={openComposer}>
            <Plus size={13} aria-hidden="true" />
            Start the first thread
          </button>
        </div>
      )}
    </section>
  );
}
