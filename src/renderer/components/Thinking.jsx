import { useState } from 'react';
import { Brain, ChevronRight } from 'lucide-react';
import { Markdown } from './Markdown.jsx';

function formatThought(ms) {
  const seconds = ms / 1000;
  if (seconds < 1) return '<1s';
  if (seconds < 10) return Math.round(seconds * 10) / 10 + 's';
  return Math.round(seconds) + 's';
}

export function Thinking({ item, onError }) {
  const [open, setOpen] = useState(false);
  const running = item.status === 'running';
  const duration =
    item.created !== undefined && item.finished !== undefined
      ? formatThought(Math.max(0, item.finished - item.created))
      : null;
  const label = running ? 'Thinking' : duration ? 'Thought for ' + duration : 'Thought';
  return (
    <div className={'thinking' + (running ? ' active' : '')}>
      <button type="button" className="thinking-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={13} className={open ? 'thinking-chevron open' : 'thinking-chevron'} />
        <Brain size={13} className={'thinking-icon' + (running ? ' live-icon' : '')} />
        <span className={running ? 'shimmer-text' : undefined}>
          {label}
          {running ? '…' : ''}
        </span>
      </button>
      {open && item.text ? (
        <div className="thinking-body">
          <Markdown text={item.text} onError={onError} />
        </div>
      ) : null}
    </div>
  );
}
