import { useState } from 'react';
import { Brain, ChevronRight } from 'lucide-react';
import { formatDuration } from '../lib/format.js';
import { Markdown } from './Markdown.jsx';

export function Thinking({ item, onError }) {
  const [open, setOpen] = useState(false);
  const running = item.status === 'running';
  const duration =
    item.created !== undefined && item.finished !== undefined
      ? formatDuration(Math.max(0, item.finished - item.created))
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
