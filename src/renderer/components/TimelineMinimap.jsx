import { useRef, useState } from 'react';

export function TimelineMinimap({ turns, current, onJump }) {
  const rail = useRef(null);
  const [preview, setPreview] = useState(null);
  const turn = preview === null ? null : turns[preview];
  const prompt = turn?.text || turn?.attachments[0] || 'Message';
  const reply = turn?.items.findLast((item) => item.kind === 'text')?.text;

  return (
    <nav className="minimap" aria-label="Conversation minimap" onMouseLeave={() => setPreview(null)}>
      <div
        className="minimap-rail"
        ref={rail}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            setPreview(null);
            return;
          }
          if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
          const buttons = [...rail.current.querySelectorAll('button')];
          const from = buttons.indexOf(document.activeElement);
          let to = from + (event.key === 'ArrowUp' ? -1 : 1);
          if (event.key === 'Home') to = 0;
          if (event.key === 'End') to = buttons.length - 1;
          event.preventDefault();
          buttons[Math.max(0, Math.min(to, buttons.length - 1))]?.focus();
        }}
      >
        {turns.map((entry, index) => {
          const label = (entry.text || entry.attachments[0] || 'Message').replace(/\s+/g, ' ').slice(0, 90);
          return (
            <button
              key={entry.id}
              type="button"
              aria-current={current === index ? 'location' : undefined}
              aria-label={`Turn ${index + 1}: ${label}`}
              onMouseEnter={() => setPreview(index)}
              onFocus={() => setPreview(index)}
              onBlur={() => setPreview(null)}
              onClick={() => {
                setPreview(null);
                onJump(index);
              }}
            >
              <span />
            </button>
          );
        })}
      </div>
      {turn && (
        <div className="minimap-preview" aria-hidden="true">
          <strong>{prompt.slice(0, 180)}</strong>
          {reply && <span>{reply.slice(0, 220)}</span>}
        </div>
      )}
    </nav>
  );
}
