import { useEffect, useRef, useState } from 'react';
import { CircleAlert, FileText, Square } from 'lucide-react';
import { formatTime } from '../lib/format.js';
import { buildTurnBlocks } from '../lib/turnFold.js';
import { Activity } from './Activity.jsx';
import { BrailleSpinner } from './BrailleSpinner.jsx';
import { CompactionDivider } from './CompactionDivider.jsx';
import { TurnFold } from './TurnFold.jsx';

function UserCopyButton({ text }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      className="turn-copy"
      aria-label="Copy message"
      onClick={() => {
        void navigator.clipboard
          .writeText(text ?? '')
          .then(() => {
            setCopied(true);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => setCopied(false), 1500);
          })
          .catch(() => {});
      }}
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

export function TurnView({ turn, onReply, onError }) {
  const assistantItems = turn.items.filter((item) => !(item.kind === 'compaction' && item.source === 'manual'));
  const injected = turn.items.some((item) => item.kind === 'agent-poke');
  const blocks = buildTurnBlocks({ ...turn, items: assistantItems });
  return (
    <article className="turn" data-turn tabIndex={-1}>
      {!injected && (
        <div className="user-turn">
          <div className="user-message">
            {turn.text && <div>{turn.text}</div>}
            {turn.attachments.length > 0 && (
              <div className="message-files">
                {turn.attachments.map((file, index) => (
                  <span key={index}>
                    <FileText size={13} />
                    {file}
                  </span>
                ))}
              </div>
            )}
          </div>
          <div className="turn-meta">
            <UserCopyButton text={turn.text} />
            <time className="turn-time">{formatTime(turn.created)}</time>
          </div>
        </div>
      )}
      <div className="assistant-message" role="group" aria-label="Assistant reply">
        {blocks.map((block) =>
          block.type === 'fold' ? (
            <TurnFold key={block.id} fold={block} onReply={onReply} onError={onError} />
          ) : (
            <Activity key={block.item.id} item={block.item} reply={onReply} onError={onError} />
          ),
        )}
        {turn.status === 'running' &&
          !turn.items.some((item) => item.status === 'pending') &&
          !(turn.items.at(-1)?.kind === 'reasoning' && turn.items.at(-1).status === 'running') && (
            <div className="activity-row" role="status">
              <BrailleSpinner />
              <span className="shimmer-text">{turn.items.length ? 'Working' : 'Thinking'}</span>
              <span className="activity-dots">…</span>
            </div>
          )}
        {turn.error && (
          <div className="turn-error" role="alert">
            <CircleAlert size={15} />
            {turn.error}
          </div>
        )}
        {turn.status === 'stopped' && !turn.error && (
          <div className="activity-row">
            <Square size={11} />
            Stopped
          </div>
        )}
      </div>
      {turn.items
        .filter((item) => item.kind === 'compaction' && item.source === 'manual')
        .map((item) => (
          <CompactionDivider key={item.id} item={item} />
        ))}
    </article>
  );
}
