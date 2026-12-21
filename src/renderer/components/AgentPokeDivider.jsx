import { Bot } from 'lucide-react';
import { agentPokeNoteText } from '../lib/agentDisplay.js';
import { Markdown } from './Markdown.jsx';

export function AgentPokeDivider({ item, onError }) {
  const summary = agentPokeNoteText(item);
  return (
    <div className="agent-poke">
      <div className="compaction-divider" role="separator" aria-label="Agent poke">
        <span className="compaction-rule" aria-hidden="true" />
        <span className="compaction-label">
          <Bot size={12} aria-hidden="true" />
          Agent poke
        </span>
        <span className="compaction-rule" aria-hidden="true" />
      </div>
      {summary && (
        <div className="agent-poke-note">
          <Markdown text={summary} onError={onError} />
        </div>
      )}
    </div>
  );
}
