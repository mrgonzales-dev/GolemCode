import { useState } from 'react';
import { ArrowUp, ChevronDown, ChevronUp, FileText, ListPlus, Pencil, X } from 'lucide-react';
import { QUEUE_VISIBLE_ROWS, visibleQueuedItems } from '../lib/queueDisplay.js';

export function QueuedMessages({
  queue,
  queueHeld,
  busy,
  canSteer,
  editingId,
  onSendNow,
  onEdit,
  onRemove,
  onReorder,
  onCancelEdit,
  pendingSend = false,
}) {
  const [expanded, setExpanded] = useState(false);
  if (!queue.length) return null;
  const { items, hidden } = visibleQueuedItems(queue, expanded);
  const count = queue.length;
  const collapsible = count > QUEUE_VISIBLE_ROWS;
  const sendTitle =
    busy && canSteer
      ? 'Send into the current turn'
      : busy
        ? 'Wait for the current operation to finish'
        : 'Start a turn with this message';

  return (
    <section className="queue-strip" aria-label="Queued messages">
      <span className="sr-only" aria-live="polite">
        {count === 1 ? '1 queued message' : count + ' queued messages'}
      </span>
      <ol className="queue-list">
        {items.map((item) => {
          const index = queue.findIndex((entry) => entry.id === item.id);
          const editing = editingId === item.id;
          const locked = editingId !== null && !editing;
          const sendDisabled = !editing && (locked || (busy && !canSteer));
          return (
            <li
              key={item.id}
              className={'queue-item' + (editing ? ' editing' : '')}
              aria-label={`Queued message ${index + 1} of ${count}, not sent`}
              aria-current={editing ? 'true' : undefined}
            >
              <div className="queue-marker">
                <ListPlus size={12} aria-hidden="true" />
                <span>{editing ? 'Editing in composer' : queueHeld ? 'Queued · Paused' : 'Queued'}</span>
              </div>
              <div className="queue-bubble">
                {item.text && <div>{item.text}</div>}
                {item.attachments?.length > 0 && (
                  <div className="message-files">
                    {item.attachments.map((file, fileIndex) => (
                      <span key={fileIndex}>
                        <FileText size={13} aria-hidden="true" />
                        {file.name}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div className="queue-actions">
                {editing ? (
                  <button type="button" className="queue-action" disabled={pendingSend} onClick={onCancelEdit}>
                    Cancel
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="queue-action"
                      disabled={sendDisabled}
                      title={
                        sendDisabled && busy && !canSteer
                          ? sendTitle
                          : busy && canSteer
                            ? sendTitle
                            : 'Start a turn with this message'
                      }
                      onClick={() => onSendNow(item.id)}
                    >
                      <ArrowUp size={12} aria-hidden="true" /> {queueHeld && !busy ? 'Resume' : 'Send now'}
                    </button>
                    <button
                      type="button"
                      className="queue-icon"
                      aria-label="Edit queued message"
                      title="Edit in the composer"
                      disabled={locked}
                      onClick={() => onEdit(item)}
                    >
                      <Pencil size={12} aria-hidden="true" />
                    </button>
                    {queue.length > 1 && (
                      <>
                        <button
                          type="button"
                          className="queue-icon"
                          aria-label="Move queued message up"
                          title="Move up"
                          disabled={locked || index === 0}
                          onClick={() => onReorder(item.id, queue[index - 1]?.id ?? null)}
                        >
                          <ChevronUp size={13} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="queue-icon"
                          aria-label="Move queued message down"
                          title="Move down"
                          disabled={locked || index === queue.length - 1}
                          onClick={() => onReorder(item.id, queue[index + 2]?.id ?? null)}
                        >
                          <ChevronDown size={13} aria-hidden="true" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="queue-icon"
                      aria-label="Remove queued message"
                      title="Remove"
                      disabled={locked}
                      onClick={() => onRemove(item.id)}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {collapsible && (
        <button type="button" className="queue-toggle" onClick={() => setExpanded((value) => !value)}>
          {expanded ? 'Show fewer' : `Show all (${count})`}
        </button>
      )}
      {hidden > 0 && (
        <span className="sr-only" aria-hidden="true">
          {hidden} more queued
        </span>
      )}
    </section>
  );
}
