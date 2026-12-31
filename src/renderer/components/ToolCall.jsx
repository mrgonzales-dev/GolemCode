import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronRight,
  CircleAlert,
  FileText,
  FolderOpen,
  Globe,
  Image,
  Pencil,
  Search,
  Square,
  Terminal,
  Wrench,
} from 'lucide-react';
import { DiffStat, ToolDiff } from './ToolDiff.jsx';
import { ImagePreviewDialog } from './Attachments.jsx';
import { diffRevealLine, toolDiff } from '../lib/toolDiff.js';
import { copyToClipboard } from '../lib/clipboard.js';
import { bytesDataUrl } from '../../shared/imageBytes.js';
import { toolImagePath } from '../../shared/toolImages.js';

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
  const [copyState, setCopyState] = useState('idle');
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  const onCopy = () => {
    void copyToClipboard(value).then((ok) => {
      setCopyState(ok ? 'copied' : 'failed');
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopyState('idle'), ok ? 1500 : 2200);
    });
  };

  const copyLabel = copyState === 'copied' ? 'Copied' : copyState === 'failed' ? 'Copy failed' : 'Copy';
  const copyAriaLabel =
    copyState === 'copied'
      ? `${label} copied`
      : copyState === 'failed'
        ? `Could not copy ${label.toLowerCase()}`
        : `Copy ${label.toLowerCase()}`;

  return (
    <div className={'tool-block' + (error ? ' error' : '')}>
      <div className="tool-block-head">
        <span className="tool-label">
          {error && <CircleAlert size={12} />}
          {label}
        </span>
        <button
          type="button"
          className={'tool-copy' + (copyState === 'failed' ? ' copy-failed' : '')}
          aria-label={copyAriaLabel}
          title={copyState === 'failed' ? 'Copy failed — clipboard unavailable' : undefined}
          onClick={onCopy}
        >
          {copyLabel}
        </button>
      </div>
      <pre>{value}</pre>
    </div>
  );
}

function useToolImage(item, chatId, turnId) {
  const path = toolImagePath(item);
  const itemId = item.id;
  const key = path && JSON.stringify([chatId, turnId, itemId, path]);
  const [image, setImage] = useState(null);
  useEffect(() => {
    if (!key) return;
    let active = true;
    void window.golem
      .toolImage(chatId, turnId, itemId)
      .then(async (file) => {
        if (!active || !file) return;
        const src = bytesDataUrl(file.bytes, file.mime);
        const preview = new window.Image();
        preview.src = src;
        await preview.decode();
        if (active) setImage({ key, name: file.name, src });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [key, chatId, turnId, itemId]);
  return image?.key === key ? image : null;
}

export function ToolCall({ item, chatId, turnId, onOpenFile }) {
  const [expanded, setExpanded] = useState(null);
  const [preview, setPreview] = useState(false);
  const closePreview = useCallback(() => setPreview(false), []);
  const image = useToolImage(item, chatId, turnId);
  const open = expanded ?? Boolean(image);
  const running = item.status === 'running';
  const diff = toolDiff(item);
  const hasDetail = Boolean(diff) || item.input !== undefined || Boolean(item.output) || Boolean(item.error);
  const Icon = image ? Image : TOOL_ICONS[item.name] || Wrench;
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
        onClick={() => setExpanded(!open)}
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
          {image ? (
            <button
              type="button"
              className="tool-image"
              aria-label={'Preview ' + image.name}
              onClick={() => setPreview(true)}
            >
              <img src={image.src} alt={image.name} />
            </button>
          ) : diff ? (
            <ToolDiff diff={diff} onOpenFile={onOpenFile} revealLine={diff ? diffRevealLine(diff) : 1} />
          ) : (
            inputText !== undefined && <ToolBlock label={inputLabel} value={inputText} />
          )}
          {!image && !diff && item.output && <ToolBlock label="Output" value={item.output} />}
          {item.error && <ToolBlock label="Error" value={item.error} error />}
        </div>
      )}
      {image && preview && <ImagePreviewDialog images={[image]} onClose={closePreview} />}
    </div>
  );
}
