import { CircleAlert, FileText, Square } from 'lucide-react';
import { formatTime } from '../lib/format.js';
import { Activity } from './Activity.jsx';
import { BrailleSpinner } from './BrailleSpinner.jsx';
import { CompactionDivider } from './CompactionDivider.jsx';

export function TurnView({ turn, onReply, onError }) {
  return (
    <article className="turn" data-turn tabIndex={-1}>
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
      <time className="turn-time">{formatTime(turn.created)}</time>
      <div className="assistant-message" role="group" aria-label="Assistant reply">
        {turn.items
          .filter((item) => !(item.kind === 'compaction' && item.source === 'manual'))
          .map((item) => (
            <Activity item={item} key={item.id} reply={onReply} onError={onError} />
          ))}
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
