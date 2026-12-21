import { useState } from 'react';
import { ArrowUpRight, Bot, ChevronDown, Square, X } from 'lucide-react';
import { agentRowView } from '../lib/agentDisplay.js';
import { BrailleSpinner } from './BrailleSpinner.jsx';

export function AgentsCard({ agents, selectedAgentId, handoffAgentId = null, onSelect, onStop, onHandoff, onRemove }) {
  const [collapsed, setCollapsed] = useState(false);
  if (!agents?.length) return null;
  return (
    <aside className="agents-card" aria-label="Agents">
      <button
        type="button"
        className="agents-card-header"
        aria-expanded={!collapsed}
        aria-label={collapsed ? 'Expand agents' : 'Collapse agents'}
        onClick={() => setCollapsed((value) => !value)}
      >
        <Bot size={14} aria-hidden="true" />
        <span className="agents-card-title">Agents</span>
        <span className="agents-card-count" aria-label={`${agents.length} agents`}>
          {agents.length}
        </span>
        <ChevronDown size={13} className={'agents-card-chevron' + (collapsed ? ' collapsed' : '')} aria-hidden="true" />
      </button>
      {!collapsed && (
        <div className="agents-list" role="list">
          {agents.map((agent) => {
            const selected = agent.id === selectedAgentId;
            const view = agentRowView(agent);
            const status = view.status;
            return (
              <div key={agent.id} className={'agent-row' + (selected ? ' selected' : '')} role="listitem">
                <button
                  type="button"
                  className="agent-row-main"
                  aria-current={selected ? 'true' : undefined}
                  title={agent.title}
                  onClick={() => onSelect?.(agent.id)}
                >
                  <span className="agent-row-status" aria-hidden="true">
                    {status === 'running' ? <BrailleSpinner /> : <span className={'agent-dot status-' + status} />}
                  </span>
                  <span className="agent-row-text">
                    <span className={'agent-row-title' + (view.shimmer ? ' agent-poke-shimmer' : '')}>
                      {agent.title}
                    </span>
                    <span className="agent-row-state">{view.label}</span>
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
      )}
    </aside>
  );
}
