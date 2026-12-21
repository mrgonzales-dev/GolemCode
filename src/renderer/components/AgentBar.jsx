import { ArrowLeft } from 'lucide-react';

export function AgentBar({ threadTitle, agentTitle, onBack }) {
  return (
    <div className="agent-bar">
      <button
        type="button"
        className="agent-back"
        aria-label={'Back to ' + threadTitle}
        title={'Back to ' + threadTitle}
        onClick={onBack}
      >
        <ArrowLeft size={14} aria-hidden="true" />
        <span className="agent-back-thread">{threadTitle}</span>
      </button>
      <span className="agent-bar-current" title={agentTitle}>
        {agentTitle}
      </span>
    </div>
  );
}
