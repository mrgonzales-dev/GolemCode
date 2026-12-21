import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { markdownHtml } from './markdown.js';
import {
  ArrowUp,
  Brain,
  Check,
  ChevronRight,
  CircleAlert,
  CodeXml,
  CornerUpRight,
  FileText,
  Folder,
  FolderOpen,
  Globe,
  ListPlus,
  Minimize2,
  Minus,
  Paperclip,
  Pencil,
  Plus,
  Search,
  Square,
  Terminal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { ModelPicker, modelKey } from './ModelPicker.jsx';
import { QueuedMessages } from './QueuedMessages.jsx';
import { SlashCommandMenu } from './SlashCommandMenu.jsx';
import { TimelineMinimap } from './TimelineMinimap.jsx';
import { resolveComposerDispatch } from './composerDispatch.js';
import { steerMarker } from './queueDisplay.js';
import { matchSlashCommands, parseSlashCommand } from './slashCommands.js';

const api = window.golem;
const modLabel = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
const BRAILLE_FRAMES = ['⣾', '⣽', '⣻', '⢿', '⡿', '⣟', '⣯', '⣷'];

function BrailleSpinner() {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setFrame((value) => (value + 1) % BRAILLE_FRAMES.length), 85);
    return () => clearInterval(timer);
  }, []);
  return (
    <span className="braille-spinner" aria-hidden="true">
      {BRAILLE_FRAMES[frame]}
    </span>
  );
}
const formatDirectory = (directory) => directory?.split(/[\\/]/).filter(Boolean).at(-1) || 'Workspace';
const formatDate = (value) => {
  const date = value instanceof Date ? value : new Date(value);
  const options = { month: 'short', day: 'numeric' };
  if (date.getFullYear() !== new Date().getFullYear()) options.year = 'numeric';
  return new Intl.DateTimeFormat(undefined, options).format(date);
};
const formatTime = (value) =>
  new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(
    value instanceof Date ? value : new Date(value),
  );

function IconButton({ label, children, className = '', ...props }) {
  return (
    <button type="button" aria-label={label} title={label} className={'icon-button ' + className} {...props}>
      {children}
    </button>
  );
}

function Markdown({ text, onError }) {
  const container = useRef(null);
  const html = useMemo(() => markdownHtml(text), [text]);
  useEffect(() => {
    const root = container.current;
    if (!root) return;
    const buttons = [...root.querySelectorAll('pre')].map((pre) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'copy-code';
      button.textContent = 'Copy';
      button.addEventListener('click', () => {
        const clone = pre.cloneNode(true);
        clone.querySelector('.copy-code')?.remove();
        void navigator.clipboard.writeText(clone.textContent).then(() => {
          button.textContent = 'Copied';
          setTimeout(() => {
            button.textContent = 'Copy';
          }, 1500);
        });
      });
      pre.appendChild(button);
      return button;
    });
    return () => buttons.forEach((button) => button.remove());
  }, [html]);
  return (
    <div
      ref={container}
      className="markdown"
      onClick={(event) => {
        const link = event.target.closest('a[href]');
        if (!link) return;
        event.preventDefault();
        void api.openExternal(link.getAttribute('href')).catch((error) => onError?.(error.message));
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function FormCard({ item, reply }) {
  const [answers, setAnswers] = useState({});
  const [custom, setCustom] = useState({});
  const update = (key, value) => setAnswers((previous) => ({ ...previous, [key]: value }));
  if (item.status !== 'pending') {
    return (
      <div className="activity-row">
        <Check size={14} />
        {item.name || 'Question'} <span>{item.status}</span>
      </div>
    );
  }
  return (
    <form
      className="approval"
      onSubmit={(event) => {
        event.preventDefault();
        const response = Object.fromEntries(
          item.fields.flatMap((field) => {
            let value = answers[field.key];
            if (field.type === 'multiselect' && custom[field.key]?.trim()) {
              value = [...new Set([...(value ?? []), custom[field.key].trim()])];
            } else if (value === '__golem_custom') value = custom[field.key]?.trim();
            if (field.type === 'boolean' && field.required && value === undefined) value = false;
            return value !== undefined && value !== '' ? [[field.key, value]] : [];
          }),
        );
        reply({ id: item.id, answer: response });
      }}
    >
      <strong>{item.name || 'Question from OpenCode'}</strong>
      {item.fields.map((field) => {
        const value = answers[field.key];
        const label = field.description || field.title || field.key;
        if (field.type === 'external') {
          return <p key={field.key}>{label}</p>;
        }
        if (field.type === 'multiselect') {
          return (
            <fieldset key={field.key}>
              <legend>{label}</legend>
              {field.options.map((option) => (
                <label key={option.value} className="checkbox">
                  <input
                    type="checkbox"
                    checked={value?.includes(option.value) ?? false}
                    onChange={(event) => {
                      update(
                        field.key,
                        event.target.checked
                          ? [...(value ?? []), option.value]
                          : value.filter((candidate) => candidate !== option.value),
                      );
                    }}
                  />
                  {option.label || option.value}
                </label>
              ))}
              {field.custom && (
                <input
                  aria-label={'Custom answer for ' + label}
                  placeholder="Custom answer"
                  value={custom[field.key] ?? ''}
                  onChange={(event) => setCustom((previous) => ({ ...previous, [field.key]: event.target.value }))}
                />
              )}
            </fieldset>
          );
        }
        return (
          <div className="answer-field" key={field.key}>
            <label htmlFor={item.id + field.key}>{label}</label>
            {field.options?.length ? (
              <>
                <select
                  id={item.id + field.key}
                  value={value ?? ''}
                  required={field.required}
                  onChange={(event) => update(field.key, event.target.value)}
                >
                  <option value="">Select an answer</option>
                  {field.options.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label || option.value}
                    </option>
                  ))}
                  {field.custom && <option value="__golem_custom">Custom answer</option>}
                </select>
                {value === '__golem_custom' && (
                  <input
                    required
                    aria-label={'Custom answer for ' + label}
                    value={custom[field.key] ?? ''}
                    onChange={(event) => setCustom((previous) => ({ ...previous, [field.key]: event.target.value }))}
                  />
                )}
              </>
            ) : field.type === 'boolean' ? (
              <input
                id={item.id + field.key}
                type="checkbox"
                checked={value ?? false}
                onChange={(event) => update(field.key, event.target.checked)}
              />
            ) : (
              <input
                id={item.id + field.key}
                type={['number', 'integer'].includes(field.type) ? 'number' : 'text'}
                step={field.type === 'number' ? 'any' : undefined}
                value={value ?? ''}
                required={field.required}
                onChange={(event) => {
                  const input = event.target;
                  update(field.key, input.type === 'number' && input.value !== '' ? input.valueAsNumber : input.value);
                }}
              />
            )}
          </div>
        );
      })}
      <div className="approval-actions">
        <button type="submit" disabled={item.replying}>
          Submit answer
        </button>
        <button type="button" disabled={item.replying} onClick={() => reply({ id: item.id, answer: null })}>
          Dismiss
        </button>
      </div>
    </form>
  );
}

function formatThought(ms) {
  const seconds = ms / 1000;
  if (seconds < 1) return '<1s';
  if (seconds < 10) return Math.round(seconds * 10) / 10 + 's';
  return Math.round(seconds) + 's';
}

function Thinking({ item, onError }) {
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

function SteerMessage({ item }) {
  const { label, title } = steerMarker(item);
  return (
    <div className={'steer-item' + (item.status === 'cancelled' ? ' cancelled' : '')} data-steer-status={item.status}>
      <div className="steer-marker" title={title}>
        <CornerUpRight size={12} aria-hidden="true" />
        <span>{label}</span>
      </div>
      <div className="steer-bubble">
        {item.text && <div>{item.text}</div>}
        {item.attachments?.length > 0 && (
          <div className="message-files">
            {item.attachments.map((file, index) => (
              <span key={index}>
                <FileText size={13} aria-hidden="true" />
                {file}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function CompactionDivider({ item }) {
  const label = item.source === 'automatic' ? 'Context compacted automatically' : 'Context compacted';
  return (
    <div className="compaction-divider" role="separator" aria-label={label}>
      <span className="compaction-rule" aria-hidden="true" />
      <span className="compaction-label">
        <Minimize2 size={12} aria-hidden="true" />
        {label}
      </span>
      <span className="compaction-rule" aria-hidden="true" />
    </div>
  );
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

function ToolCall({ item }) {
  const [open, setOpen] = useState(false);
  const running = item.status === 'running';
  const hasDetail = item.input !== undefined || Boolean(item.output) || Boolean(item.error);
  const Icon = TOOL_ICONS[item.name] || Wrench;
  const summary = toolSummary(item);
  const inputText = item.input !== undefined ? toolInputText(item) : undefined;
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
        <span className={'tool-status' + (running ? ' shimmer-text' : '')}>
          {item.status === 'completed' && <Check size={12} strokeWidth={2.4} />}
          {item.status === 'failed' && <CircleAlert size={12} />}
          {item.status === 'stopped' && <Square size={9} fill="currentColor" />}
          {statusLabel}
        </span>
      </button>
      {open && hasDetail && (
        <div className="tool-detail">
          {inputText !== undefined && <ToolBlock label={inputLabel} value={inputText} />}
          {item.output && <ToolBlock label="Output" value={item.output} />}
          {item.error && <ToolBlock label="Error" value={item.error} error />}
        </div>
      )}
    </div>
  );
}

function HistoryRow({ chat, isCurrent, disabled, onOpen, onRename, onRemove }) {
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(chat.title);
  const [confirming, setConfirming] = useState(false);
  const confirmTimer = useRef(null);
  useEffect(() => () => clearTimeout(confirmTimer.current), []);

  const armDelete = () => {
    if (!confirming) {
      setConfirming(true);
      clearTimeout(confirmTimer.current);
      confirmTimer.current = setTimeout(() => setConfirming(false), 3500);
      return;
    }
    clearTimeout(confirmTimer.current);
    setConfirming(false);
    onRemove(chat.id);
  };

  const commitRename = () => {
    setEditing(false);
    const title = draftTitle.trim();
    if (title && title !== chat.title) onRename(chat.id, title);
  };

  if (editing) {
    return (
      <div className="history-row editing">
        <input
          autoFocus
          value={draftTitle}
          aria-label="Chat name"
          onChange={(event) => setDraftTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commitRename();
            if (event.key === 'Escape') {
              setDraftTitle(chat.title);
              setEditing(false);
            }
          }}
          onBlur={commitRename}
        />
      </div>
    );
  }

  return (
    <div className={'history-row' + (isCurrent ? ' current' : '')}>
      <button type="button" className="history-open" disabled={disabled} aria-current={isCurrent} onClick={onOpen}>
        <span>
          {chat.title}
          <small>{formatDirectory(chat.directory)}</small>
        </span>
        <time>{formatDate(chat.updated)}</time>
      </button>
      <span className="history-actions">
        <button
          type="button"
          aria-label={'Rename ' + chat.title}
          title="Rename"
          onClick={() => {
            setDraftTitle(chat.title);
            setEditing(true);
          }}
        >
          <Pencil size={12} />
        </button>
        <button
          type="button"
          className={confirming ? 'confirm' : ''}
          aria-label={confirming ? 'Confirm delete' : 'Delete chat'}
          title={confirming ? 'Click again to delete' : 'Delete'}
          onClick={armDelete}
        >
          {confirming ? 'Delete?' : <Trash2 size={12} />}
        </button>
      </span>
    </div>
  );
}

function Activity({ item, reply, onError }) {
  if (item.kind === 'notice') return null;
  if (item.kind === 'text') return item.text && <Markdown text={item.text} onError={onError} />;
  if (item.kind === 'reasoning') return <Thinking item={item} onError={onError} />;
  if (item.kind === 'tool') return <ToolCall item={item} />;
  if (item.kind === 'steer') return <SteerMessage item={item} />;
  if (item.kind === 'compaction') return <CompactionDivider item={item} />;
  if (item.kind === 'form') return <FormCard item={item} reply={reply} />;
  if (item.kind === 'permission' && item.status === 'pending') {
    return (
      <div className="approval">
        <strong>Permission requested</strong>
        <p>{item.name}</p>
        {item.resources.length > 0 && <pre>{item.resources.join('\n')}</pre>}
        <div className="approval-actions">
          <button type="button" disabled={item.replying} onClick={() => reply({ id: item.id, decision: 'once' })}>
            Allow once
          </button>
          {item.save?.length > 0 && (
            <button type="button" disabled={item.replying} onClick={() => reply({ id: item.id, decision: 'always' })}>
              Always allow
            </button>
          )}
          <button type="button" disabled={item.replying} onClick={() => reply({ id: item.id, decision: 'reject' })}>
            Deny
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="activity-row">
      {item.status === 'running' ? <BrailleSpinner /> : <CodeXml size={14} />}
      {item.kind === 'permission' ? 'Permission · ' + item.name : item.name}
      <span>{item.status}</span>
    </div>
  );
}

export function App() {
  const [state, setState] = useState({ history: [], models: [], connection: 'connecting' });
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState([]);
  const [localError, setLocalError] = useState('');
  const [history, setHistory] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [currentTurn, setCurrentTurn] = useState(-1);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [editingQueuedId, setEditingQueuedId] = useState(null);
  const queuedEditDraft = useRef(null);
  const editor = useRef(null);
  const scroll = useRef(null);
  const footer = useRef(null);
  const [composerSpace, setComposerSpace] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState(null);
  const [commandActive, setCommandActive] = useState(0);
  const [commandDismissed, setCommandDismissed] = useState(false);
  const composer = useRef(null);
  const atBottom = useRef(true);
  const pinnedTop = useRef(0);
  const drafts = useRef(new Map());
  const dragDepth = useRef(0);
  const lastChat = useRef();
  const stateRef = useRef(null);
  const pickingFiles = useRef(false);
  const historyButton = useRef(null);
  const pinToBottom = useCallback(() => {
    const area = scroll.current;
    if (!area || !atBottom.current) return;
    area.scrollTop = area.scrollHeight;
    pinnedTop.current = area.scrollTop;
  }, []);
  const current = state.current;
  const hasTurns = Boolean(current?.turns.length);
  if (!state.busy && stopping) setStopping(false);
  const busy = state.busy || sending;
  const selection = current?.selection;
  const selected =
    state.models.find((model) => selection && modelKey(model) === modelKey(selection)) ??
    state.models.find((model) => model.isDefault) ??
    state.models[0];
  const variant =
    selected && selection && modelKey(selected) === modelKey(selection) && selected.variants.includes(selection.variant)
      ? selection.variant
      : '';
  const error = localError || state.error || state.storageError;
  const compaction = state.compaction?.status === 'completed' ? null : state.compaction;
  const compactionMessage =
    compaction?.message ??
    {
      running: 'Compacting context…',
      stopped: 'Compaction stopped.',
      failed: 'OpenCode could not compact this session.',
    }[compaction?.status];
  const commandPalette = commandQuery !== null;
  const commandMatches = matchSlashCommands(commandPalette ? commandQuery : text);
  const showCommands =
    !pickerOpen && editingQueuedId === null && (commandPalette || (!commandDismissed && commandMatches.length > 0));
  const commandIndex = Math.min(commandActive, Math.max(0, commandMatches.length - 1));
  const inlineCommand = parseSlashCommand(text);
  const running = Boolean(state.busy);
  const primaryAction = resolveComposerDispatch({
    running,
    canSteer: Boolean(state.canSteer),
    followUpBehavior: state.followUpBehavior ?? 'steer',
  });
  const actionLabel =
    primaryAction === 'steer' ? 'Steer message' : primaryAction === 'queue' ? 'Queue message' : 'Send message';
  const actionTitle =
    primaryAction === 'steer'
      ? `Steer message · ${modLabel}+Enter to queue`
      : primaryAction === 'queue'
        ? running && state.canSteer
          ? `Queue message · ${modLabel}+Enter to steer`
          : 'Queue message'
        : 'Send message';
  const hasContent = Boolean(text.trim() || attachments.length);
  const sendDisabled = sending || (!selected && !inlineCommand) || !hasContent;

  useEffect(() => {
    let changed = false;
    const update = (value) => {
      changed = true;
      stateRef.current = value;
      setState(value);
    };
    const unsubscribe = api.subscribe(update);
    api
      .snapshot()
      .then((value) => {
        if (!changed) update(value);
      })
      .catch((error) => setLocalError(error.message));
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!history) return;
    const dismiss = (event) => {
      if (!historyButton.current?.contains(event.target)) setHistory(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [history]);

  useEffect(() => {
    if (!current || current.id === lastChat.current) return;
    const previousChatId = lastChat.current;
    if (editingQueuedId && queuedEditDraft.current && previousChatId) {
      drafts.current.set(previousChatId, {
        text: queuedEditDraft.current.text,
        attachments: queuedEditDraft.current.attachments,
      });
    }
    if (editingQueuedId) void api.cancelQueuedEdit().catch(() => {});
    queuedEditDraft.current = null;
    setEditingQueuedId(null);
    lastChat.current = current.id;
    const draft = drafts.current.get(current.id);
    setText(draft?.text ?? '');
    setAttachments(draft?.attachments ?? []);
    setLocalError('');
    setHistory(false);
    setCommandQuery(null);
    setCommandDismissed(false);
    setCommandActive(0);
    atBottom.current = true;
    setCurrentTurn(-1);
    editor.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-run only when the chat id changes, not on every turn update
  }, [current?.id]);

  useLayoutEffect(() => {
    if (atBottom.current) {
      pinToBottom();
      setCurrentTurn((state.current?.turns.length ?? 0) - 1);
    }
  }, [state, current, composerSpace, pinToBottom]);

  useEffect(() => {
    const area = footer.current;
    if (!area) return;
    const update = () => setComposerSpace(area.offsetHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(area);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const thread = scroll.current?.querySelector('.thread');
    if (!thread) return;
    const observer = new ResizeObserver(pinToBottom);
    observer.observe(thread);
    return () => observer.disconnect();
  }, [current?.id, hasTurns, pinToBottom]);

  useEffect(() => {
    const area = editor.current;
    if (!area) return;
    area.style.height = '0';
    area.style.height = Math.min(area.scrollHeight, 176) + 'px';
  }, [text]);

  async function run(action) {
    setLocalError('');
    try {
      await action();
    } catch (error) {
      setLocalError(error.message);
    }
  }

  function draft(value, files, remember = true) {
    setText(value);
    setAttachments(files);
    if (remember && current) {
      if (drafts.current.size > 50) drafts.current.delete(drafts.current.keys().next().value);
      drafts.current.set(current.id, { text: value, attachments: files });
    }
  }

  async function startQueuedEdit(item) {
    if (sending || editingQueuedId !== null) return;
    setLocalError('');
    try {
      await api.beginQueuedEdit(item.id);
    } catch (error) {
      setLocalError(error.message);
      return;
    }
    queuedEditDraft.current = { text, attachments };
    setEditingQueuedId(item.id);
    const files = (item.attachments ?? []).map((file) => ({ ...file, id: crypto.randomUUID() }));
    draft(item.text ?? '', files, false);
    requestAnimationFrame(() => editor.current?.focus());
  }

  function cancelQueuedEdit() {
    if (editingQueuedId === null) return;
    const previous = queuedEditDraft.current;
    queuedEditDraft.current = null;
    setEditingQueuedId(null);
    draft(previous?.text ?? '', previous?.attachments ?? []);
    void api.cancelQueuedEdit().catch((error) => setLocalError(error.message));
    requestAnimationFrame(() => editor.current?.focus());
  }

  async function saveQueuedEdit() {
    if (!editingQueuedId || sending) return;
    const previous = queuedEditDraft.current;
    setSending(true);
    setLocalError('');
    try {
      await api.editQueued(editingQueuedId, { text, attachments });
      queuedEditDraft.current = null;
      setEditingQueuedId(null);
      draft(previous?.text ?? '', previous?.attachments ?? []);
      requestAnimationFrame(() => editor.current?.focus());
    } catch (error) {
      setLocalError(error.message);
    } finally {
      setSending(false);
    }
  }

  async function addFiles(load, count) {
    if (pickingFiles.current) return;
    const limit = 6 - attachments.length;
    if (limit < 1 || count > limit) {
      setLocalError('Attach up to six files.');
      return;
    }
    pickingFiles.current = true;
    const id = current?.id;
    const remember = editingQueuedId === null;
    const latest = remember ? (drafts.current.get(id) ?? { text, attachments }) : { text, attachments };
    await run(async () => {
      const added = await load(limit);
      if (!added.length || stateRef.current?.current?.id !== id) return;
      if (latest.attachments.length + added.length > 6) throw new Error('Attach up to six files.');
      draft(
        latest.text,
        [...latest.attachments, ...added.map((file) => ({ ...file, id: crypto.randomUUID() }))],
        remember,
      );
    });
    pickingFiles.current = false;
  }

  function importFiles(files) {
    if (!files.length) return;
    void addFiles(
      () =>
        Promise.all(
          files.map(async (file) => {
            if (file.size > 5 * 1024 * 1024) throw new Error('Each file must be 5 MB or smaller.');
            return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
          }),
        ),
      files.length,
    );
  }

  async function send(alternate = false) {
    if (editingQueuedId) {
      await saveQueuedEdit();
      return;
    }
    if (inlineCommand) {
      await executeCommand(inlineCommand, false);
      return;
    }
    if (text.trim() === '/') {
      setCommandDismissed(false);
      return;
    }
    if (!selected || sending || (!text.trim() && !attachments.length)) return;
    const action = resolveComposerDispatch({
      running: Boolean(state.busy),
      canSteer: Boolean(state.canSteer),
      followUpBehavior: state.followUpBehavior ?? 'steer',
      alternate,
    });
    const submitted = { text, attachments };
    setSending(true);
    setHistory(false);
    setLocalError('');
    atBottom.current = true;
    setCurrentTurn(-1);
    draft('', []);
    try {
      await api.send({
        text: submitted.text,
        attachments: submitted.attachments,
        model: { id: selected.id, providerID: selected.providerID, variant },
        mode: action === 'send' ? 'auto' : action,
      });
      requestAnimationFrame(() => editor.current?.focus());
    } catch (error) {
      setLocalError(error.message);
      if (!editor.current?.value) draft(submitted.text, submitted.attachments);
    } finally {
      setSending(false);
    }
  }

  async function stop() {
    if (stopping) return;
    setStopping(true);
    await run(() => api.stop());
    setStopping(false);
  }

  function commandUnavailable(id) {
    if (id === 'stop') return !busy ? 'No operation is running.' : stopping ? 'Stopping…' : '';
    if (busy) return 'Stop the current operation first.';
    if (id === 'compact' && !current?.session) return 'Send a message before compacting.';
    if ((id === 'model' || id === 'compact') && !selected) return 'Choose an available model.';
    return '';
  }

  function dismissCommands(restoreFocus = false) {
    setCommandQuery(null);
    setCommandDismissed(true);
    if (restoreFocus) editor.current?.focus();
  }

  async function executeCommand(id, palette) {
    const unavailable =
      palette || !attachments.length ? commandUnavailable(id) : 'Remove attachments before running this command.';
    if (unavailable) {
      setLocalError(unavailable);
      return;
    }
    if (id === 'stop') {
      dismissCommands(true);
      await stop();
      return;
    }
    if (id === 'model') {
      if (!palette) draft('', []);
      setLocalError('');
      dismissCommands();
      setPickerOpen(true);
      return;
    }
    setSending(true);
    await run(async () => {
      if (id === 'clear') await api.open(null);
      else await api.compact({ id: selected.id, providerID: selected.providerID, variant });
      if (!palette) draft('', []);
      dismissCommands(true);
    });
    setSending(false);
  }

  function commandKeys(event, palette) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return false;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      dismissCommands(true);
      return true;
    }
    if (['ArrowDown', 'ArrowUp'].includes(event.key) && commandMatches.length) {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setCommandActive((commandIndex + step + commandMatches.length) % commandMatches.length);
      return true;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      const entry = commandMatches[commandIndex];
      if (entry) void executeCommand(entry.id, palette);
      return true;
    }
    return false;
  }

  function jumpToTurn(index) {
    const area = scroll.current;
    const target = area?.querySelectorAll('[data-turn]')[index];
    if (!target) return;
    atBottom.current = index === current.turns.length - 1;
    setCurrentTurn(index);
    area.scrollTop += target.getBoundingClientRect().top - area.getBoundingClientRect().top - 18;
    target.focus({ preventScroll: true });
  }

  return (
    <div
      className={'shell' + (!current?.turns.length ? ' shell-empty' : '')}
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key === '/' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          setPickerOpen(false);
          setHistory(false);
          setCommandQuery('/');
          setCommandActive(busy ? 2 : 0);
          return;
        }
        if (event.key === 'Escape' && history) {
          setHistory(false);
          historyButton.current?.querySelector('button')?.focus();
        }
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') {
          event.preventDefault();
          if (!busy) void run(() => api.open(null));
        }
      }}
    >
      <header
        className="titlebar"
        onDoubleClick={(event) => {
          if (!event.target.closest('button')) void api.window('maximize');
        }}
      >
        <div className="history-wrap" ref={historyButton}>
          <button
            type="button"
            className="wordmark"
            aria-expanded={history}
            aria-label="GOLEM CODE"
            onClick={() => setHistory(!history)}
          >
            GOLEM CODE
          </button>
          {history && (
            <div className="history-popover" aria-label="Chat actions">
              <button
                type="button"
                className="history-link"
                disabled={busy}
                onClick={() => {
                  setHistory(false);
                  void run(() => api.open(null));
                }}
              >
                <span>
                  <Plus size={14} /> New chat
                </span>
              </button>
              <button
                type="button"
                className="history-link"
                disabled={busy}
                onClick={() => {
                  setHistory(false);
                  void run(() => api.folder());
                }}
              >
                <span>
                  <Folder size={14} /> Choose workspace
                </span>
                <small>{formatDirectory(current?.directory)}</small>
              </button>
              {state.backgroundCompaction?.supported && (
                <button
                  className="history-link"
                  type="button"
                  aria-pressed={state.backgroundCompaction.enabled}
                  onClick={() => void run(() => api.backgroundCompaction(!state.backgroundCompaction.enabled))}
                  title="Applies the next time GolemCode starts OpenCode"
                >
                  <span>Background compaction</span>
                  <small>{state.backgroundCompaction.enabled ? 'Allowed' : 'Off'}</small>
                </button>
              )}
              <button
                className="history-link"
                type="button"
                onClick={() =>
                  void run(() =>
                    api.setFollowUpBehavior((state.followUpBehavior ?? 'steer') === 'steer' ? 'queue' : 'steer'),
                  )
                }
                title="Messages sent while a turn is running: steer the current turn or queue behind it"
              >
                <span>Follow-ups</span>
                <small>{(state.followUpBehavior ?? 'steer') === 'queue' ? 'Queue' : 'Steer'}</small>
              </button>
              <strong>Chat history</strong>
              {!state.history.length && <p>No conversations yet.</p>}
              {state.history.map((chat) => (
                <HistoryRow
                  key={chat.id}
                  chat={chat}
                  isCurrent={current?.id === chat.id}
                  disabled={busy}
                  onOpen={() => {
                    setHistory(false);
                    void run(() => api.open(chat.id));
                  }}
                  onRename={(id, title) => void run(() => api.rename(id, title))}
                  onRemove={(id) => void run(() => api.remove(id))}
                />
              ))}
            </div>
          )}
        </div>
        <div className="window-controls">
          <IconButton label="Minimize" onClick={() => void api.window('minimize')}>
            <Minus size={15} />
          </IconButton>
          <IconButton label="Maximize or restore" onClick={() => void api.window('maximize')}>
            <Square size={11} />
          </IconButton>
          <IconButton label="Close window" className="close-window" onClick={() => void api.window('close')}>
            <X size={15} />
          </IconButton>
        </div>
      </header>

      <main className="main" style={{ '--composer-space': `${composerSpace}px` }}>
        <div
          ref={scroll}
          className="scroll"
          onScroll={() => {
            const area = scroll.current;
            if (!area) return;
            const position = area.scrollTop;
            const atEnd = area.scrollHeight - position - area.clientHeight < 30;
            if (atEnd) atBottom.current = true;
            else if (Math.abs(position - pinnedTop.current) > 1) atBottom.current = false;
            else if (atBottom.current) pinToBottom();
            const top = area.getBoundingClientRect().top + 20;
            const turns = [...area.querySelectorAll('[data-turn]')];
            const firstVisible = turns.findIndex((turn) => turn.getBoundingClientRect().bottom > top);
            setCurrentTurn(atEnd ? turns.length - 1 : Math.max(0, firstVisible));
          }}
        >
          {current?.turns.length > 0 && (
            <section className="thread" aria-label="Conversation">
              {current.turns.map((turn) => (
                <article className="turn" key={turn.id} data-turn tabIndex={-1}>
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
                        <Activity
                          item={item}
                          key={item.id}
                          reply={(input) => void run(() => api.reply(input))}
                          onError={setLocalError}
                        />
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
              ))}
              <div aria-hidden="true" style={{ height: composerSpace }} />
            </section>
          )}
        </div>
        {current?.turns.length > 1 && (
          <TimelineMinimap key={current.id} turns={current.turns} current={currentTurn} onJump={jumpToTurn} />
        )}
      </main>

      <footer className="footer" ref={footer}>
        <div className="composer-region">
          {!current?.turns.length && <h1 className="composer-heading">What should Golem do?</h1>}
          {error && (
            <div className="notice" role="alert">
              <CircleAlert size={15} />
              <span>{error}</span>
              {state.connection === 'offline' && (
                <button className="notice-action" type="button" onClick={() => void run(() => api.refresh())}>
                  Retry
                </button>
              )}
              {state.storageRecoverable && (
                <button
                  className="notice-action"
                  type="button"
                  onClick={() => void run(() => api.recoverStorage())}
                  title="The unreadable file is kept as a backup"
                >
                  Start fresh
                </button>
              )}
              {localError && (
                <IconButton label="Dismiss notice" onClick={() => setLocalError('')}>
                  <X size={14} />
                </IconButton>
              )}
            </div>
          )}
          {!error && state.connection === 'ready' && !state.models.length && (
            <div className="notice" role="status">
              <CircleAlert size={15} />
              <span>
                No models available. Run <code>opencode</code> and use <code>/connect</code> to connect a provider.
              </span>
              <button className="notice-action" type="button" onClick={() => void run(() => api.refresh())}>
                Refresh
              </button>
            </div>
          )}
          <QueuedMessages
            queue={current?.queue ?? []}
            queueHeld={Boolean(current?.queueHeld)}
            busy={busy}
            canSteer={Boolean(state.canSteer)}
            editingId={editingQueuedId}
            onSendNow={(id) => void run(() => api.sendQueuedNow(id))}
            onEdit={startQueuedEdit}
            onRemove={(id) => void run(() => api.removeQueued(id))}
            onReorder={(id, beforeId) => void run(() => api.reorderQueued(id, beforeId))}
            onCancelEdit={cancelQueuedEdit}
          />
          {editingQueuedId && (
            <div className="queue-edit-status">
              <Pencil size={12} aria-hidden="true" />
              <span>Editing queued message</span>
              <button type="button" className="notice-action" onClick={cancelQueuedEdit}>
                Cancel
              </button>
            </div>
          )}
          {!error && compaction && compactionMessage && (
            <div className="compaction-widget" role="status">
              {compaction.status === 'running' ? (
                <BrailleSpinner />
              ) : compaction.status === 'failed' ? (
                <CircleAlert size={13} />
              ) : (
                <Square size={10} fill="currentColor" />
              )}
              <span className={compaction.status === 'running' ? 'shimmer-text' : undefined}>{compactionMessage}</span>
            </div>
          )}
          <form
            ref={composer}
            className={'composer' + (dragging ? ' dragging' : '')}
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
            onDragEnter={(event) => {
              if (!event.dataTransfer.types.includes('Files')) return;
              event.preventDefault();
              dragDepth.current++;
              setDragging(true);
            }}
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes('Files')) event.preventDefault();
            }}
            onDragLeave={() => {
              dragDepth.current = Math.max(0, dragDepth.current - 1);
              if (!dragDepth.current) setDragging(false);
            }}
            onDrop={(event) => {
              event.preventDefault();
              dragDepth.current = 0;
              setDragging(false);
              importFiles([...event.dataTransfer.files]);
            }}
          >
            {attachments.length > 0 && (
              <div className="attachment-list">
                {attachments.map((file) => (
                  <span className="attachment" key={file.id}>
                    <FileText size={14} />
                    <span title={file.name}>{file.name}</span>
                    <IconButton
                      label={'Remove ' + file.name}
                      disabled={sending}
                      onClick={() =>
                        draft(
                          text,
                          attachments.filter((entry) => entry !== file),
                          editingQueuedId === null,
                        )
                      }
                    >
                      <X size={13} />
                    </IconButton>
                  </span>
                ))}
              </div>
            )}
            <textarea
              ref={editor}
              rows={2}
              maxLength={64000}
              spellCheck={false}
              aria-label="Message"
              aria-controls={showCommands && !commandPalette ? 'slash-command-options' : undefined}
              aria-activedescendant={
                showCommands && !commandPalette ? 'slash-command-' + commandMatches[commandIndex].id : undefined
              }
              value={text}
              placeholder={dragging ? 'Drop files to attach' : 'Ask anything · / for commands'}
              onChange={(event) => {
                setCommandActive(0);
                setCommandDismissed(false);
                draft(event.target.value, attachments, editingQueuedId === null);
              }}
              onPaste={(event) => {
                const files = [...event.clipboardData.files];
                if (!files.length) return;
                event.preventDefault();
                importFiles(files);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && editingQueuedId) {
                  event.preventDefault();
                  event.stopPropagation();
                  cancelQueuedEdit();
                  return;
                }
                if (showCommands && !commandPalette && commandKeys(event, false)) return;
                if (
                  event.key === 'Enter' &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing &&
                  event.keyCode !== 229
                ) {
                  event.preventDefault();
                  void send(event.ctrlKey || event.metaKey);
                }
              }}
            />
            <div className="composer-toolbar">
              <IconButton
                label="Attach files"
                disabled={!current}
                onClick={() => void addFiles((limit) => api.pickFiles(limit), 0)}
              >
                <Paperclip size={17} />
              </IconButton>
              <div className="toolbar-spacer"></div>
              <ModelPicker
                models={state.models}
                selected={selected}
                variant={variant}
                permission={current?.permission}
                permissions={state.permissions}
                open={pickerOpen}
                onOpenChange={setPickerOpen}
                disabled={busy || !state.models.length || editingQueuedId !== null}
                onPick={(model, effort) =>
                  void run(() => api.pick({ providerID: model.providerID, id: model.id, variant: effort }))
                }
                onPermission={(level) => void run(() => api.permission(level))}
              />
              {editingQueuedId ? (
                <>
                  <button
                    type="submit"
                    className="send-button"
                    aria-label="Update queued message"
                    title="Update queued message"
                    disabled={sending || !hasContent}
                  >
                    <Check size={17} strokeWidth={2.4} />
                  </button>
                  {busy && (
                    <IconButton
                      label="Stop generation"
                      className="stop-button"
                      disabled={stopping}
                      onClick={() => void stop()}
                    >
                      <Square size={13} fill="currentColor" />
                    </IconButton>
                  )}
                </>
              ) : busy ? (
                <>
                  {hasContent && (
                    <button
                      type="submit"
                      className="send-button"
                      aria-label={actionLabel}
                      title={actionTitle}
                      disabled={sendDisabled}
                      onClick={(event) => {
                        if ((event.ctrlKey || event.metaKey) && running && state.canSteer) {
                          event.preventDefault();
                          void send(true);
                        }
                      }}
                    >
                      {primaryAction === 'steer' ? (
                        <CornerUpRight size={18} strokeWidth={2.2} />
                      ) : primaryAction === 'queue' ? (
                        <ListPlus size={18} strokeWidth={2.2} />
                      ) : (
                        <ArrowUp size={19} strokeWidth={2.3} />
                      )}
                    </button>
                  )}
                  <IconButton
                    label="Stop generation"
                    className={hasContent ? 'stop-button' : 'send-button'}
                    disabled={stopping}
                    onClick={() => void stop()}
                  >
                    <Square size={13} fill="currentColor" />
                  </IconButton>
                </>
              ) : (
                <button
                  type="submit"
                  className="send-button"
                  aria-label="Send message"
                  title="Send message"
                  disabled={sendDisabled}
                >
                  <ArrowUp size={19} strokeWidth={2.3} />
                </button>
              )}
            </div>
          </form>
          {showCommands && (
            <SlashCommandMenu
              anchor={composer}
              palette={commandPalette}
              value={commandQuery ?? ''}
              commands={commandMatches.map((command) => ({
                ...command,
                unavailable: commandUnavailable(command.id),
              }))}
              active={commandIndex}
              onChange={(value) => {
                setCommandQuery(value);
                setCommandActive(0);
              }}
              onKeyDown={(event) => commandKeys(event, true)}
              onDismiss={() => dismissCommands()}
              onSelect={(id) => void executeCommand(id, commandPalette)}
            />
          )}
        </div>
      </footer>
    </div>
  );
}
