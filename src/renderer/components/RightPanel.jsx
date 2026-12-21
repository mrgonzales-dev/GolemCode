import { useEffect, useState } from 'react';
import { ArrowUpRight, Bot, Compass, RefreshCw, Square, SquareMenu, X } from 'lucide-react';
import { agentRowView } from '../lib/agentDisplay.js';
import { formatWorkingDuration } from '../lib/format.js';
import { providerView } from '../lib/providers.js';
import { summarySectionView, titleSectionView } from '../lib/threadSummary.js';
import { BrailleSpinner } from './BrailleSpinner.jsx';
import { ProviderIcon } from './ProviderIcon.jsx';

function AgentWorkingDuration({ startedAt }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [startedAt]);
  return formatWorkingDuration(now - startedAt);
}

export function RightPanel({
  open,
  agents = [],
  selectedAgentId,
  handoffAgentId = null,
  threadId = null,
  threadTitle = '',
  titleRegenerating = false,
  titleHasContext = true,
  onRegenerateTitle,
  summary = '',
  summaryUpdated = null,
  summaryRegenerating = false,
  summaryHasContext = true,
  onRegenerateSummary,
  onSelect,
  onStop,
  onHandoff,
  onRemove,
}) {
  const summaryView = summarySectionView({
    summary,
    summaryUpdated,
    summaryRegenerating,
    hasContext: summaryHasContext,
  });
  const titleView = titleSectionView({
    title: threadTitle,
    titleRegenerating,
    hasContext: titleHasContext,
  });
  const summaryIdentity = `${threadId ?? ''}:${summaryView.updated ?? summaryView.text}`;
  const [reveal, setReveal] = useState({
    initialized: false,
    open: false,
    threadId: null,
    loading: false,
    identity: null,
    observing: false,
    snapshot: null,
    revealId: null,
  });
  let nextReveal = reveal;
  if (
    !reveal.initialized ||
    reveal.open !== open ||
    reveal.threadId !== threadId ||
    reveal.loading !== summaryView.loading ||
    reveal.identity !== summaryIdentity
  ) {
    let observing = reveal.observing;
    let snapshot = reveal.snapshot;
    let revealId = reveal.revealId;
    const reset = !reveal.initialized || reveal.open !== open || reveal.threadId !== threadId;
    if (reset || !open) {
      revealId = null;
      observing = false;
      snapshot = null;
      if (open && summaryView.loading) {
        observing = true;
        snapshot = summaryIdentity;
      }
    } else if (summaryView.loading) {
      if (!observing) snapshot = summaryIdentity;
      observing = true;
    } else if (observing) {
      observing = false;
      if (summaryView.text && summaryIdentity !== snapshot) revealId = summaryIdentity;
      snapshot = null;
    }
    nextReveal = {
      initialized: true,
      open,
      threadId,
      loading: summaryView.loading,
      identity: summaryIdentity,
      observing,
      snapshot,
      revealId,
    };
    setReveal(nextReveal);
  }
  if (!open) return null;
  const revealing = nextReveal.revealId === summaryIdentity;
  return (
    <aside className="right-panel" aria-label="Thread details">
      <div className="right-panel-header">
        <SquareMenu size={14} aria-hidden="true" />
        <span>Thread details</span>
      </div>
      {titleView.text && (
        <section className="thread-details-title-row" aria-label="Thread title">
          <h2 className="thread-details-title" title={titleView.text}>
            {titleView.text}
          </h2>
          <button
            type="button"
            className={'thread-summary-action' + (titleView.loading ? ' thread-summary-action-loading' : '')}
            aria-label={titleView.buttonLabel}
            title={titleView.buttonTitle}
            disabled={!titleView.canRegenerate}
            onClick={() => onRegenerateTitle?.()}
          >
            <RefreshCw size={12} aria-hidden="true" />
          </button>
        </section>
      )}
      <section className="thread-summary-section" aria-label="Thread summary">
        <div className="thread-summary-head">
          <Compass size={13} aria-hidden="true" />
          <span className={'thread-summary-title' + (summaryView.loading ? ' shimmer-text' : '')}>Summary</span>
          <button
            type="button"
            className={'thread-summary-action' + (summaryView.loading ? ' thread-summary-action-loading' : '')}
            aria-label={summaryView.buttonLabel}
            title={summaryView.buttonTitle}
            disabled={!summaryView.canRegenerate}
            onClick={() => onRegenerateSummary?.()}
          >
            <RefreshCw size={12} aria-hidden="true" />
          </button>
        </div>
        <div
          className="thread-summary-body"
          role="status"
          aria-live="polite"
          title={summaryView.updated ? 'Updated ' + new Date(summaryView.updated).toLocaleString() : undefined}
        >
          {summaryView.text && (
            <p
              key={summaryView.updated ?? summaryView.text}
              className={
                'thread-summary-text' +
                (summaryView.loading ? ' shimmer-text' : revealing ? ' thread-summary-text-reveal' : '')
              }
            >
              {summaryView.text}
            </p>
          )}
          {!summaryView.text && summaryView.status === 'loading' && (
            <p className="thread-summary-placeholder shimmer-text">{summaryView.message}</p>
          )}
          {!summaryView.text && summaryView.status === 'error' && (
            <p className="thread-summary-placeholder thread-summary-error">{summaryView.message}</p>
          )}
          {!summaryView.text && summaryView.status === 'empty' && (
            <p className="thread-summary-placeholder">{summaryView.message}</p>
          )}
        </div>
      </section>
      <div className="right-panel-section-head">
        <Bot size={14} aria-hidden="true" />
        <span>Agents</span>
        {agents.length > 0 && (
          <span className="right-panel-count" aria-label={agents.length === 1 ? '1 agent' : `${agents.length} agents`}>
            {agents.length}
          </span>
        )}
      </div>
      <div className="right-panel-body">
        {agents.length > 0 ? (
          <div className="agents-list" role="list">
            {agents.map((agent) => {
              const selected = agent.id === selectedAgentId;
              const view = agentRowView(agent);
              const status = view.status;
              const state = view.shimmer ? 'done' : status;
              const showState = status !== 'idle' || view.shimmer;
              const provider = providerView(agent.selection?.providerID);
              const workingSince = Number.isFinite(agent.workingSince) ? agent.workingSince : agent.updated;
              const working = status === 'running';
              return (
                <div key={agent.id} className={'agent-row' + (selected ? ' selected' : '')} role="listitem">
                  <button
                    type="button"
                    className="agent-row-main"
                    aria-current={selected ? 'true' : undefined}
                    title={agent.title}
                    onClick={() => onSelect?.(agent.id)}
                  >
                    <span className="agent-row-provider" aria-hidden="true">
                      <ProviderIcon group={provider.group} label={provider.label} size={16} plain />
                    </span>
                    <span className="agent-row-text">
                      <span className={'agent-row-title' + (view.shimmer ? ' agent-poke-shimmer' : '')}>
                        {agent.title}
                      </span>
                      {showState && (
                        <span className={'agent-row-state state-' + state}>
                          <span className={'agent-dot status-' + status} aria-hidden="true" />
                          {working ? (
                            <>
                              <span className="agent-working-label">Working</span>
                              {Number.isFinite(workingSince) && (
                                <span className="agent-working-duration">
                                  <AgentWorkingDuration key={workingSince} startedAt={workingSince} />
                                </span>
                              )}
                            </>
                          ) : (
                            view.label
                          )}
                        </span>
                      )}
                    </span>
                  </button>
                  <span className="agent-row-actions">
                    <button
                      type="button"
                      className="agent-row-action"
                      aria-label={(agent.busy ? 'Take over agent ' : 'Hand off agent ') + agent.title}
                      title={agent.busy ? 'Take over in main thread' : 'Hand off to main thread'}
                      disabled={handoffAgentId === agent.id}
                      onClick={(event) => {
                        event.stopPropagation();
                        onHandoff?.(agent.id);
                      }}
                    >
                      {handoffAgentId === agent.id ? <BrailleSpinner /> : <ArrowUpRight size={12} aria-hidden="true" />}
                    </button>
                    {agent.busy ? (
                      <button
                        type="button"
                        className="agent-row-action"
                        aria-label={'Stop agent ' + agent.title}
                        title="Stop agent"
                        onClick={(event) => {
                          event.stopPropagation();
                          onStop?.(agent.id);
                        }}
                      >
                        <Square size={10} fill="currentColor" aria-hidden="true" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="agent-row-action"
                        aria-label={'Remove agent ' + agent.title}
                        title="Remove agent"
                        onClick={(event) => {
                          event.stopPropagation();
                          onRemove?.(agent.id);
                        }}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="right-panel-empty">
            <p>No agents yet</p>
          </div>
        )}
      </div>
    </aside>
  );
}
