import { useState } from 'react';
import {
  Check,
  ChevronRight,
  CircleAlert,
  FileText,
  FolderOpen,
  Globe,
  Pencil,
  Search,
  Square,
  Terminal,
  Wrench,
} from 'lucide-react';
import { DiffStat, ToolDiff } from './ToolDiff.jsx';
import { diffRevealLine, toolDiff } from '../lib/toolDiff.js';

const toolValue = (value) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return text.length > 20_000 ? text.slice(0, 20_000) + '\n…' : text;
};

const TOOL_ICONS = {
  shell: Terminal,
  bash: Terminal,
  read: FileText,
  write: Pencil,
  edit: Pencil,
  patch: Pencil,
  apply_patch: Pencil,
  grep: Search,
  glob: Search,
  list: FolderOpen,
  webfetch: Globe,
  websearch: Globe,
  web_fetch: Globe,
  web_search: Globe,
};

const singleLine = (value) => String(value).replace(/\s+/g, ' ').trim();

function toolSummary(item) {
  const input = item.input;
  if (typeof input === 'string') return singleLine(input);
  if (!input || typeof input !== 'object') return '';
  if (typeof input.command === 'string') return singleLine(input.command);
  if (typeof input.pattern === 'string') {
    const where = typeof input.path === 'string' ? ` in ${input.path}` : '';
    return singleLine(input.pattern + where);
  }
  for (const key of ['filePath', 'path', 'url', 'query', 'description', 'prompt']) {
    if (typeof input[key] === 'string') return singleLine(input[key]);
  }
  const first = Object.values(input).find((value) => typeof value === 'string');
  return first ? singleLine(first) : '';
}

function toolInputText(item) {
  const input = item.input;
  if (typeof input === 'string') return input;
  if (input && typeof input === 'object') {
    if (typeof input.command === 'string') return input.command;
    const keys = Object.keys(input);
    if (keys.length === 1 && typeof input[keys[0]] === 'string') return input[keys[0]];
  }
  return toolValue(input);
}

function ToolBlock({ label, value, error }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className={'tool-block' + (error ? ' error' : '')}>
      <div className="tool-block-head">
        <span className="tool-label">
          {error && <CircleAlert size={12} />}
          {label}
        </span>
        <button
          type="button"
          className="tool-copy"
          onClick={() => {
            void navigator.clipboard
              .writeText(value)
              .then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              })
              .catch(() => {});
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>{value}</pre>
    </div>
  );
}

export function ToolCall({ item, onOpenFile }) {
  const [open, setOpen] = useState(false);
  const running = item.status === 'running';
  const diff = toolDiff(item);
  const hasDetail = Boolean(diff) || item.input !== undefined || Boolean(item.output) || Boolean(item.error);
  const Icon = TOOL_ICONS[item.name] || Wrench;
  const summary = toolSummary(item);
  const inputText = !diff && item.input !== undefined ? toolInputText(item) : undefined;
  const inputLabel =
    item.input && typeof item.input === 'object' && typeof item.input.command === 'string' ? 'Command' : 'Input';
  const statusLabel = item.status === 'completed' ? 'done' : item.status;
  return (
    <div className={'tool-call' + (running ? ' running' : '') + (open ? ' open' : '')}>
      <button
        type="button"
        className="thinking-toggle tool-toggle"
        aria-expanded={open}
        disabled={!hasDetail}
        onClick={() => setOpen(!open)}
      >
        <ChevronRight size={13} className={open ? 'thinking-chevron open' : 'thinking-chevron'} />
        <Icon size={13} className={'thinking-icon tool-icon' + (running ? ' live-icon' : '')} />
        <span className="tool-heading">
          <span className={'tool-name' + (running ? ' shimmer-text' : '')}>{item.name}</span>
          {summary && (
            <span className="tool-summary" title={summary}>
              {summary}
            </span>
          )}
        </span>
        {diff && <DiffStat additions={diff.additions} deletions={diff.deletions} />}
        <span className={'tool-status' + (running ? ' shimmer-text' : '')}>
          {item.status === 'completed' && <Check size={12} strokeWidth={2.4} />}
          {item.status === 'failed' && <CircleAlert size={12} />}
          {item.status === 'stopped' && <Square size={9} fill="currentColor" />}
          {statusLabel}
        </span>
      </button>
      {open && hasDetail && (
        <div className="tool-detail">
          {diff ? (
            <ToolDiff diff={diff} onOpenFile={onOpenFile} revealLine={diff ? diffRevealLine(diff) : 1} />
          ) : (
            inputText !== undefined && <ToolBlock label={inputLabel} value={inputText} />
          )}
          {!diff && item.output && <ToolBlock label="Output" value={item.output} />}
          {item.error && <ToolBlock label="Error" value={item.error} error />}
        </div>
      )}
    </div>
  );
}
