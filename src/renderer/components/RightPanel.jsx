import { ArrowUpRight, Bot, Square, X } from 'lucide-react';
import { agentRowView } from '../lib/agentDisplay.js';
import { BrailleSpinner } from './BrailleSpinner.jsx';

export function RightPanel({
  open,
  agents = [],
  selectedAgentId,
  handoffAgentId = null,
  onSelect,
  onStop,
  onHandoff,
  onRemove,
}) {
  if (!open) return null;
  return (
    <aside className="right-panel" aria-label="Right panel">
      <div className="right-panel-header">
        <Bot size={14} aria-hidden="true" />
        <span>Agents</span>
        <span className="right-panel-count" aria-label={`${agents.length} agents`}>
          {agents.length}
        </span>
      </div>
      <div className="right-panel-body">
        {agents.length > 0 ? (
          <div className="agents-list" role="list">
            {agents.map((agent) => {
              const selected = agent.id === selectedAgentId;
              const view = agentRowView(agent);
              const status = view.status;
              const showState = status !== 'idle' || view.shimmer;
              return (
                <div key={agent.id} className={'agent-row' + (selected ? ' selected' : '')} role="listitem">
                  <button
                    type="button"
                    className="agent-row-main"
                    aria-current={selected ? 'true' : undefined}
                    title={agent.title}
                    onClick={() => onSelect?.(agent.id)}
                  >
                    <span className="agent-row-avatar" aria-hidden="true">
                      <Bot size={16} strokeWidth={1.9} />
                      <span className="agent-row-status">
                        <span className={'agent-dot status-' + status} />
                      </span>
                    </span>
                    <span className="agent-row-text">
                      <span className={'agent-row-title' + (view.shimmer ? ' agent-poke-shimmer' : '')}>
                        {agent.title}
                      </span>
                      {showState && (
                        <span className={'agent-row-state state-' + (view.shimmer ? 'done' : status)}>
                          {view.label}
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
            <Bot size={18} aria-hidden="true" />
            <p>No agents yet</p>
            <span>
              Use the agent button in the composer or <code>/spawn &lt;query&gt;</code> to start one.
            </span>
          </div>
        )}
      </div>
    </aside>
  );
}
