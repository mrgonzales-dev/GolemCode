import { CodeXml } from 'lucide-react';
import { AgentPokeDivider } from './AgentPokeDivider.jsx';
import { BrailleSpinner } from './icons/BrailleSpinner.jsx';
import { CompactionDivider } from './CompactionDivider.jsx';
import { Markdown } from './Markdown.jsx';
import { PermissionCard } from './PermissionCard.jsx';
import { QuestionCard } from './QuestionCard.jsx';
import { SteerMessage } from './SteerMessage.jsx';
import { Thinking } from './Thinking.jsx';
import { ToolCall } from './ToolCall.jsx';

export function Activity({ item, chatId, turnId, reply, onError, onOpenFile }) {
  if (item.kind === 'notice') return null;
  if (item.kind === 'text') return item.text && <Markdown text={item.text} onError={onError} htmlVisuals />;
  if (item.kind === 'reasoning') return <Thinking item={item} onError={onError} />;
  if (item.kind === 'tool') return <ToolCall item={item} chatId={chatId} turnId={turnId} onOpenFile={onOpenFile} />;
  if (item.kind === 'steer') return <SteerMessage item={item} />;
  if (item.kind === 'compaction') return <CompactionDivider item={item} />;
  if (item.kind === 'agent-poke') return <AgentPokeDivider item={item} onError={onError} />;
  if (item.kind === 'form') return <QuestionCard item={item} />;
  if (item.kind === 'permission' && item.status === 'pending') {
    return <PermissionCard item={item} reply={reply} />;
  }
  return (
    <div className="activity-row">
      {item.status === 'running' ? <BrailleSpinner /> : <CodeXml size={14} />}
      {item.kind === 'permission' ? 'Permission · ' + item.name : item.name}
      <span>{item.status}</span>
    </div>
  );
}
