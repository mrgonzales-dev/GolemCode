import { Bot } from 'lucide-react';

export function AgentPokeDivider({ item }) {
  const title = item.title || 'Agent';
  return (
    <div className="compaction-divider" role="separator" aria-label={`Agent poke from ${title}`}>
      <span className="compaction-rule" aria-hidden="true" />
      <span className="compaction-label">
        <Bot size={12} aria-hidden="true" />
        Agent poke · {title}
      </span>
      <span className="compaction-rule" aria-hidden="true" />
    </div>
  );
}
