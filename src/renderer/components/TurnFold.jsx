import { useId, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { Activity } from './Activity.jsx';

export function TurnFold({ fold, chatId, turnId, onReply, onError, onOpenFile }) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  return (
    <div className="turn-fold" data-turn-fold="true">
      <button
        type="button"
        className="turn-fold-toggle"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronRight size={13} className={'turn-fold-chevron' + (open ? ' open' : '')} aria-hidden="true" />
        <span className="turn-fold-label">{fold.label}</span>
      </button>
      {open && (
        <div id={bodyId} className="turn-fold-body">
          {fold.items.map((item) => (
            <Activity
              key={item.id}
              item={item}
              chatId={chatId}
              turnId={turnId}
              reply={onReply}
              onError={onError}
              onOpenFile={onOpenFile}
            />
          ))}
        </div>
      )}
    </div>
  );
}
