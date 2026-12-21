import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Bot,
  CircleAlert,
  LoaderCircle,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { insertDictation } from '../lib/dictation.js';
import { dictationSubmitCopy, dictationSubmitMode } from '../lib/voiceUi.js';
import { workspaceChangesView } from '../lib/workspaceChanges.js';
import { ComposerAttachments } from './Attachments.jsx';
import { BrailleSpinner } from './BrailleSpinner.jsx';
import { ComposerDictationPill, ComposerVoice, VoiceNotice } from './ComposerVoice.jsx';
import { IconButton } from './IconButton.jsx';
import { ModelPicker } from './ModelPicker.jsx';

const ACTIVE_STATUSES = new Set(['running', 'waiting', 'resuming', 'compacting']);

function StatusGlyph({ status }) {
  if (ACTIVE_STATUSES.has(status)) return <BrailleSpinner />;
  return <span className={'workspace-dot status-' + status} aria-hidden="true" />;
}

function WorkspaceCard({
  thread,
  active,
  onOpenThread,
  onRenameThread,
  onRemoveThread,
  onRegenerateTitle,
  onGenerateSummary,
}) {
  const title = thread.title || (thread.isDraft ? 'New thread' : 'Untitled thread');
  const summary = thread.summary?.trim() ?? '';
  const changeView = workspaceChangesView(thread.changes);
  const summaryRegenerating = Boolean(thread.summaryRegenerating);
  const titleRegenerating = Boolean(thread.titleRegenerating);
  const busy = Boolean(thread.busy);
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(title);
  const [confirming, setConfirming] = useState(false);
  const confirmTimer = useRef(null);
  const cardRef = useRef(null);
  const agentTitle = thread.agents.length ? thread.agents.map((agent) => agent.title).join('\n') : undefined;

  useEffect(() => () => clearTimeout(confirmTimer.current), []);
  useEffect(() => {
    if (!confirming) return undefined;
    const onPointerDown = (event) => {
      if (!cardRef.current?.contains(event.target)) {
        clearTimeout(confirmTimer.current);
        setConfirming(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [confirming]);

  const open = () => {
    if (editing) return;
    onOpenThread?.(thread.id);
  };

  const startRename = (event) => {
    event.stopPropagation();
    setDraftTitle(title);
    setEditing(true);
  };

  const commitRename = () => {
    if (!editing) return;
    setEditing(false);
    const next = draftTitle.trim();
    if (next && next !== thread.title) onRenameThread?.(thread.id, next);
  };

  const cancelRename = () => {
    setDraftTitle(thread.title);
    setEditing(false);
  };

  const armDelete = (event) => {
    event.stopPropagation();
    if (busy) return;
    if (!confirming) {
      setConfirming(true);
      clearTimeout(confirmTimer.current);
      confirmTimer.current = setTimeout(() => setConfirming(false), 3500);
      return;
    }
    clearTimeout(confirmTimer.current);
    setConfirming(false);
    onRemoveThread?.(thread.id);
  };

  return (
    <article
      ref={cardRef}
      className={'workspace-card' + (active ? ' current' : '')}
      role="button"
      tabIndex={0}
      aria-label={`Open thread: ${title}`}
      onClick={(event) => {
        if (
          event.target.closest(
            '.workspace-card-actions, .workspace-card-title-input, .workspace-card-generate, .workspace-card-summary-action',
          )
        ) {
          return;
        }
        open();
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          open();
        }
      }}
    >
      <div className="workspace-card-head">
        <span className="workspace-card-glyph">
          <StatusGlyph status={thread.status} />
        </span>
        {editing ? (
          <input
            autoFocus
            className="workspace-card-title-input"
            aria-label="Thread name"
            value={draftTitle}
            maxLength={80}
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => setDraftTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                commitRename();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                cancelRename();
              }
            }}
            onBlur={commitRename}
          />
        ) : (
          <span className="workspace-card-title">{title}</span>
        )}
        {thread.agents.length > 0 && (
          <span className="workspace-card-agents" title={agentTitle}>
            <Bot size={11} aria-hidden="true" />
            {thread.agents.length}
          </span>
        )}
        <span className="workspace-card-actions">
          <button
            type="button"
            className="workspace-card-action"
            aria-label={`Regenerate title for ${title}`}
            title={titleRegenerating ? 'Regenerating title…' : 'Regenerate title'}
            disabled={titleRegenerating}
            onClick={(event) => {
              event.stopPropagation();
              onRegenerateTitle?.(thread.id);
            }}
          >
            {titleRegenerating ? <BrailleSpinner /> : <RefreshCw size={11} aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="workspace-card-action"
            aria-label={`Rename ${title}`}
            title="Rename"
            onClick={startRename}
          >
            <Pencil size={11} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={'workspace-card-action' + (confirming ? ' confirm' : '')}
            aria-label={confirming ? 'Confirm delete thread' : 'Delete thread'}
            title={
              busy ? 'Stop the running thread before deleting it' : confirming ? 'Click again to delete' : 'Delete'
            }
            disabled={busy}
            onClick={armDelete}
          >
            {confirming ? 'Delete?' : <Trash2 size={11} aria-hidden="true" />}
          </button>
        </span>
      </div>
      <span className="workspace-card-summary-title" title={title}>
        {title}
      </span>
      {summary ? (
        <div className="workspace-card-summary-row">
          <div className="workspace-card-summary" title={summary}>
            {summary}
          </div>
          <button
            type="button"
            className="workspace-card-action workspace-card-summary-action"
            aria-label={`Regenerate summary for ${title}`}
            title={
              !thread.summaryHasContext
                ? 'Start a conversation before summarizing'
                : summaryRegenerating
                  ? 'Regenerating summary…'
                  : 'Regenerate summary'
            }
            disabled={summaryRegenerating || !thread.summaryHasContext}
            onClick={(event) => {
              event.stopPropagation();
              onGenerateSummary?.(thread.id);
            }}
          >
            {summaryRegenerating ? <BrailleSpinner /> : <Sparkles size={11} aria-hidden="true" />}
          </button>
        </div>
      ) : (
        <div className="workspace-card-summary-empty">
          <button
            type="button"
            className="workspace-card-generate"
            disabled={summaryRegenerating || !thread.summaryHasContext}
            title={
              !thread.summaryHasContext
                ? 'Start a conversation before summarizing'
                : summaryRegenerating
                  ? 'Summarizing…'
                  : 'Generate summary'
            }
            onClick={(event) => {
              event.stopPropagation();
              onGenerateSummary?.(thread.id);
            }}
          >
            {summaryRegenerating ? <BrailleSpinner /> : <Sparkles size={12} aria-hidden="true" />}
            {summaryRegenerating ? 'Summarizing…' : 'Generate summary'}
          </button>
        </div>
      )}
      <span className="workspace-card-foot" aria-label={changeView.ariaLabel}>
        <span className="workspace-card-change-files">{changeView.filesLabel}</span>
        {!changeView.empty && (
          <span className="workspace-card-change-stats" aria-hidden="true">
            <span className="workspace-card-change-add">{changeView.additionsLabel}</span>
            <span className="workspace-card-change-del">{changeView.deletionsLabel}</span>
          </span>
        )}
      </span>
    </article>
  );
}

export function WorkspaceView({
  projectTitle,
  threads,
  currentId,
  models = [],
  defaultModel = null,
  defaultVariant = '',
  voice,
  dictationShortcut,
  error,
  onDismissError,
  onOpenThread,
  onCreateThread,
  onPickFiles,
  onOpenSettings,
  registerVoiceInsert,
  onRenameThread,
  onRemoveThread,
  onRegenerateTitle,
  onGenerateSummary,
}) {
  const [composerOpen, setComposerOpen] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [attachments, setAttachments] = useState([]);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [pickedModel, setPickedModel] = useState(null);
  const [pickedVariant, setPickedVariant] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const inputRef = useRef(null);
  const gridRef = useRef(null);
  const promptRef = useRef('');
  const attachmentsRef = useRef([]);
  const pickingRef = useRef(false);
  const threadIds = threads.map((thread) => thread.id).join('|');
  const activeCount = threads.filter((thread) => ACTIVE_STATUSES.has(thread.status)).length;
  const activeModel = pickedModel ?? defaultModel ?? models.find((model) => model.isDefault) ?? models[0] ?? null;
  const activeVariant = pickedModel ? pickedVariant : defaultVariant || '';
  const voicePhase = voice?.phase ?? 'idle';
  const voicePending = Boolean(voice?.sendPending);
  const submitMode = dictationSubmitMode({ phase: voicePhase, pendingSend: voicePending });
  const dictationCopy = dictationSubmitCopy({ mode: submitMode, phase: voicePhase });
  const sendDisabled =
    creating ||
    !activeModel ||
    submitMode === 'blocked' ||
    submitMode === 'pending' ||
    (!prompt.trim() && !attachments.length && submitMode !== 'queue');
  const voiceBusy = Boolean(
    voice && (voice.sendPending || ['starting', 'recording', 'transcribing'].includes(voice.phase)),
  );

  useEffect(() => {
    promptRef.current = prompt;
  }, [prompt]);

  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);

  useEffect(() => {
    if (composerOpen) inputRef.current?.focus();
  }, [composerOpen]);

  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return undefined;
    const updateConnectors = () => {
      const gridTop = grid.getBoundingClientRect().top;
      for (const shell of grid.querySelectorAll('.workspace-card-shell')) {
        const height = Math.max(18, Math.round(shell.getBoundingClientRect().top - gridTop + 18));
        shell.style.setProperty('--connector-height', `${height}px`);
      }
    };
    updateConnectors();
    const observer = new ResizeObserver(updateConnectors);
    observer.observe(grid);
    return () => observer.disconnect();
  }, [threadIds]);

  useEffect(() => {
    if (!registerVoiceInsert) return undefined;
    registerVoiceInsert((transcript) => {
      const area = inputRef.current;
      const value = area?.value ?? promptRef.current;
      const start = area?.selectionStart ?? value.length;
      const end = area?.selectionEnd ?? value.length;
      const result = insertDictation({ text: value, selection: { start, end } }, transcript);
      if (!result.inserted) return { inserted: false };
      setPrompt(result.text);
      requestAnimationFrame(() => {
        const next = inputRef.current;
        if (!next) return;
        next.focus();
        next.setSelectionRange(result.selection.start, result.selection.end);
      });
      return { inserted: true, text: result.text };
    });
    return () => registerVoiceInsert(null);
  }, [registerVoiceInsert]);

  async function addFiles(load, count) {
    if (pickingRef.current || creating) return;
    const limit = 6 - attachments.length;
    if (limit < 1 || count > limit) {
      setCreateError('Attach up to six files.');
      return;
    }
    pickingRef.current = true;
    try {
      const added = await load(limit);
      if (!added?.length) return;
      if (attachments.length + added.length > 6) throw new Error('Attach up to six files.');
      setAttachments((current) => [...current, ...added.map((file) => ({ ...file, id: crypto.randomUUID() }))]);
    } catch (reason) {
      setCreateError(reason?.message || 'Could not attach files.');
    } finally {
      pickingRef.current = false;
    }
  }

  function importFiles(files) {
    if (!files?.length || creating) return;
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

  function openComposer() {
    setCreateError('');
    setPickerOpen(false);
    setComposerOpen(true);
  }

  function closeComposer() {
    if (creating || submitMode === 'pending') return;
    if (voice && (voice.phase === 'recording' || voice.phase === 'starting' || voice.sendPending)) voice.cancel();
    setCreateError('');
    setPickerOpen(false);
    setComposerOpen(false);
  }

  async function submitPrompt(event, snapshot = null) {
    event?.preventDefault?.();
    if (creating) return;
    const mode = dictationSubmitMode({ phase: voice?.phase ?? 'idle', pendingSend: Boolean(voice?.sendPending) });
    if (!snapshot) {
      if (mode === 'blocked' || mode === 'pending') return;
      if (mode === 'queue') {
        const queued = voice?.submitAfterDictation?.((result) => {
          if (!result?.inserted) return;
          void submitPrompt(null, { text: result.text, files: attachmentsRef.current });
        });
        if (queued) return;
      }
    }
    const draftText = snapshot?.text ?? prompt;
    const files = snapshot?.files ?? attachments;
    if (!draftText.trim() && !files.length) {
      setCreateError('Describe what the thread should do.');
      return;
    }
    if (!activeModel) {
      setCreateError('Choose an available model.');
      return;
    }
    setCreating(true);
    setCreateError('');
    try {
      await onCreateThread({ text: draftText, attachments: files, model: activeModel, variant: activeVariant });
      setPrompt('');
      setAttachments([]);
      setComposerOpen(false);
    } catch (reason) {
      setCreateError(reason?.message || 'Could not create thread.');
    } finally {
      setCreating(false);
    }
  }

  return (
    <section className="workspace-view" aria-label="Workspace overview">
      {error && (
        <div className="notice workspace-notice" role="alert">
          <CircleAlert size={15} />
          <span>{error}</span>
          {onDismissError && (
            <IconButton label="Dismiss notice" onClick={onDismissError}>
              <X size={14} />
            </IconButton>
          )}
        </div>
      )}
      <div className="workspace-project-node">
        <span className="workspace-project-eyebrow">Workspace</span>
        <h1 className="workspace-project-title">{projectTitle}</h1>
        <span className="workspace-project-meta">
          {threads.length} {threads.length === 1 ? 'thread' : 'threads'}
          {activeCount > 0 ? ` · ${activeCount} active` : ''}
        </span>
        <button
          type="button"
          className="workspace-new-button"
          aria-expanded={composerOpen}
          onClick={composerOpen ? closeComposer : openComposer}
        >
          <Plus size={13} aria-hidden="true" />
          New thread
        </button>
      </div>

      {composerOpen && (
        <form
          className="workspace-new-thread"
          onSubmit={submitPrompt}
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes('Files')) event.preventDefault();
          }}
          onDrop={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            importFiles([...event.dataTransfer.files]);
          }}
        >
          {voice && <ComposerDictationPill voice={voice} />}
          {voice && <VoiceNotice voice={voice} onOpenSettings={onOpenSettings} />}
          {attachments.length > 0 && (
            <ComposerAttachments
              attachments={attachments}
              disabled={creating}
              onRemove={(file) => setAttachments((current) => current.filter((entry) => entry !== file))}
            />
          )}
          <textarea
            ref={inputRef}
            rows={2}
            maxLength={64000}
            value={prompt}
            placeholder="What should this thread do?"
            aria-label="New thread prompt"
            disabled={creating}
            readOnly={submitMode === 'pending'}
            onChange={(event) => setPrompt(event.target.value)}
            onPaste={(event) => {
              const files = [...event.clipboardData.files];
              if (!files.length) return;
              event.preventDefault();
              importFiles(files);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                if (voice && (voice.phase === 'recording' || voice.phase === 'starting' || voice.sendPending)) {
                  voice.cancel();
                  return;
                }
                closeComposer();
                return;
              }
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void submitPrompt(event);
              }
            }}
          />
          {createError && (
            <span className="workspace-new-error" role="alert">
              {createError}
            </span>
          )}
          <div className="workspace-new-actions">
            <IconButton
              label="Attach files"
              disabled={creating || voiceBusy}
              onClick={() => void addFiles((limit) => onPickFiles(limit), 0)}
            >
              <Paperclip size={17} />
            </IconButton>
            {voice && <ComposerVoice voice={voice} shortcutLabel={dictationShortcut} onOpenSettings={onOpenSettings} />}
            <div className="toolbar-spacer" />
            <ModelPicker
              models={models}
              selected={activeModel}
              variant={activeVariant}
              open={pickerOpen}
              onOpenChange={setPickerOpen}
              disabled={creating || !models.length || voiceBusy}
              onPick={(model, effort) => {
                setPickedModel(model);
                setPickedVariant(effort);
              }}
            />
            <button
              type="button"
              className="workspace-cancel-button"
              disabled={creating || submitMode === 'pending'}
              onClick={closeComposer}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="send-button"
              aria-label={dictationCopy?.label ?? 'Start thread'}
              title={dictationCopy?.title ?? 'Start thread'}
              aria-busy={submitMode === 'pending' || undefined}
              disabled={sendDisabled}
            >
              {creating ? (
                <BrailleSpinner />
              ) : submitMode === 'pending' ? (
                <LoaderCircle size={16} className="voice-spin" />
              ) : (
                <ArrowUp size={19} strokeWidth={2.3} />
              )}
            </button>
          </div>
        </form>
      )}

      <div className="workspace-branch" aria-hidden="true">
        <span className="workspace-stem" />
        <span className="workspace-rail" />
      </div>

      {threads.length > 0 ? (
        <div className="workspace-thread-grid" ref={gridRef}>
          {threads.map((thread) => (
            <div key={thread.id} className="workspace-card-shell">
              <WorkspaceCard
                thread={thread}
                active={thread.id === currentId || ACTIVE_STATUSES.has(thread.status)}
                onOpenThread={onOpenThread}
                onRenameThread={onRenameThread}
                onRemoveThread={onRemoveThread}
                onRegenerateTitle={onRegenerateTitle}
                onGenerateSummary={onGenerateSummary}
              />
            </div>
          ))}
        </div>
      ) : (
        <div className="workspace-empty">
          <span>No threads in this project yet.</span>
          <button type="button" className="workspace-new-button" onClick={openComposer}>
            <Plus size={13} aria-hidden="true" />
            Start the first thread
          </button>
        </div>
      )}
    </section>
  );
}
