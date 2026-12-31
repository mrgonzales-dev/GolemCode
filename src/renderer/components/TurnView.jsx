import { useEffect, useRef, useState } from 'react';
import { CircleAlert, Square } from 'lucide-react';
import { splitNamedFiles } from '../lib/attachments.js';
import { formatTime } from '../lib/format.js';
import { buildTurnBlocks } from '../lib/turnFold.js';
import { copyToClipboard } from '../lib/clipboard.js';
import { Activity } from './Activity.jsx';
import { MessageAttachments, MessageFiles } from './Attachments.jsx';
import { BrailleSpinner } from './icons/BrailleSpinner.jsx';
import { CompactionDivider } from './CompactionDivider.jsx';
import { TurnFold } from './TurnFold.jsx';

function UserCopyButton({ text }) {
  const [copyState, setCopyState] = useState('idle');
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  const onCopy = () => {
    void copyToClipboard(text ?? '').then((ok) => {
      setCopyState(ok ? 'copied' : 'failed');
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopyState('idle'), ok ? 1500 : 2200);
    });
  };

  const label = copyState === 'copied' ? 'Copied' : copyState === 'failed' ? 'Copy failed' : 'Copy';
  return (
    <button
      type="button"
      className={'turn-copy' + (copyState === 'failed' ? ' copy-failed' : '')}
      aria-label={
        copyState === 'copied' ? 'Message copied' : copyState === 'failed' ? 'Could not copy message' : 'Copy message'
      }
      title={copyState === 'failed' ? 'Copy failed — clipboard unavailable' : undefined}
      onClick={onCopy}
    >
      {label}
    </button>
  );
}

export function TurnView({ chatId, turn, onReply, onError, onOpenFile }) {
  const assistantItems = turn.items.filter((item) => !(item.kind === 'compaction' && item.source === 'manual'));
  const injected = turn.items.some((item) => item.kind === 'agent-poke');
  const images = Array.isArray(turn.images) ? turn.images : [];
  const files = splitNamedFiles(turn.attachments ?? [], images);
  const hasBubble = Boolean(turn.text || files.length);
  const blocks = buildTurnBlocks({ ...turn, items: assistantItems });
  return (
    <article className="turn" data-turn tabIndex={-1}>
      {!injected && (
        <div className="user-turn">
          {hasBubble && (
            <div className="user-message">
              {images.length > 0 && <MessageAttachments images={images} />}
              {turn.text && <div>{turn.text}</div>}
              <MessageFiles files={files} />
            </div>
          )}
          <div className="turn-meta">
            <UserCopyButton text={turn.text} />
            <time className="turn-time">{formatTime(turn.created)}</time>
          </div>
        </div>
      )}
      <div className="assistant-message" role="group" aria-label="Assistant reply">
        {blocks.map((block) =>
          block.type === 'fold' ? (
            <TurnFold
              key={block.id}
              fold={block}
              chatId={chatId}
              turnId={turn.id}
              onReply={onReply}
              onError={onError}
              onOpenFile={onOpenFile}
            />
          ) : (
            <Activity
              key={block.item.id}
              item={block.item}
              chatId={chatId}
              turnId={turn.id}
              reply={onReply}
              onError={onError}
              onOpenFile={onOpenFile}
            />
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
