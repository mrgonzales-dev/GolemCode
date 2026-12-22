import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Bot,
  CircleAlert,
  LoaderCircle,
  MessageSquare,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { insertDictation } from '../lib/dictation.js';
import { summaryRevealTransition } from '../lib/threadSummary.js';
import { dictationSubmitCopy, dictationSubmitMode } from '../lib/voiceUi.js';
import { workspaceChangesButtonLabel, workspaceChangesView } from '../lib/workspaceChanges.js';
import { resolveWorkspaceSendModel } from '../lib/workspaceQuickChat.js';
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
  models = [],
  defaultModel = null,
  defaultVariant = '',
  onOpenThread,
  onRenameThread,
  onRemoveThread,
  onUpdateThreadSummary,
  onSendMessage,
  onOpenChanges,
  voice,
  dictationShortcut,
  onOpenSettings,
  registerVoiceTarget,
}) {
  const title = thread.title || (thread.isDraft ? 'New thread' : 'Untitled thread');
  const summary = thread.summary?.trim() ?? '';
  const summaryText = summary;
  const summaryIdentity = `${thread.summaryUpdated ?? ''}:${title}:${summaryText}`;
  const updating = Boolean(thread.summaryRegenerating);
  const canUpdate = Boolean(thread.summaryHasContext);
  const changeView = workspaceChangesView(thread.changes);
  const busy = Boolean(thread.busy);
  const voicePhase = voice?.phase ?? 'idle';
  const voicePending = Boolean(voice?.sendPending);
  const submitMode = dictationSubmitMode({ phase: voicePhase, pendingSend: voicePending });
  const dictationCopy = dictationSubmitCopy({ mode: submitMode, phase: voicePhase });
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(title);
  const [confirming, setConfirming] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatText, setChatText] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  const [chatError, setChatError] = useState('');
  const confirmTimer = useRef(null);
  const cardRef = useRef(null);
  const chatInputRef = useRef(null);
  const chatTextRef = useRef('');
  const insertCardDictationRef = useRef(null);
  const summaryRevealRef = useRef(null);
  const [summaryRevealing, setSummaryRevealing] = useState(false);
  const agentTitle = thread.agents.length ? thread.agents.map((agent) => agent.title).join('\n') : undefined;
  const sendModel = resolveWorkspaceSendModel({
    selection: thread.selection,
    models,
    fallbackModel: defaultModel,
    fallbackVariant: defaultVariant,
  });
  const sendDisabled =
    sendingChat ||
    !sendModel?.model ||
    submitMode === 'blocked' ||
    submitMode === 'pending' ||
    (!chatText.trim() && submitMode !== 'queue');

  useEffect(() => {
    chatTextRef.current = chatText;
  }, [chatText]);
  useEffect(() => () => clearTimeout(confirmTimer.current), []);
  useEffect(() => {
    if (chatOpen) chatInputRef.current?.focus();
  }, [chatOpen]);
  useEffect(() => {
    if (!chatOpen) return undefined;
    registerVoiceTarget?.(thread.id, (transcript) => insertCardDictationRef.current?.(transcript));
    return () => registerVoiceTarget?.(thread.id, null);
  }, [chatOpen, thread.id, registerVoiceTarget]);
  useEffect(() => {
    const next = summaryRevealTransition(summaryRevealRef.current, {
      regenerating: updating,
      identity: summaryIdentity,
      text: summaryText,
    });
    summaryRevealRef.current = next.state;
    setSummaryRevealing(next.revealing);
  }, [updating, summaryIdentity, summaryText]);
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

  function activateCardVoice() {
    if (!chatOpen) return;
    registerVoiceTarget?.(thread.id, (transcript) => insertCardDictationRef.current?.(transcript));
  }

  function insertCardDictation(transcript) {
    const area = chatInputRef.current;
    const value = area?.value ?? chatTextRef.current;
    const start = area?.selectionStart ?? value.length;
    const end = area?.selectionEnd ?? value.length;
    const result = insertDictation({ text: value, selection: { start, end } }, transcript);
    if (!result.inserted) return { inserted: false };
    chatTextRef.current = result.text;
    setChatText(result.text);
    if (chatError) setChatError('');
    requestAnimationFrame(() => {
      const next = chatInputRef.current;
      if (!next) return;
      next.focus();
      next.setSelectionRange(result.selection.start, result.selection.end);
    });
    return { inserted: true, text: result.text };
  }
  insertCardDictationRef.current = insertCardDictation;

  function toggleChat(event) {
    event.stopPropagation();
    if (chatOpen) {
      if (voice && (voice.phase === 'recording' || voice.phase === 'starting' || voice.sendPending)) {
        voice.cancel();
      }
      registerVoiceTarget?.(thread.id, null);
    }
    setChatError('');
    setChatOpen((open) => !open);
  }

  async function submitQuickChat(event, snapshot = null) {
    event?.preventDefault?.();
    if (sendingChat) return;
    const mode = dictationSubmitMode({ phase: voice?.phase ?? 'idle', pendingSend: Boolean(voice?.sendPending) });
    if (!snapshot) {
      if (mode === 'blocked' || mode === 'pending') return;
      if (mode === 'queue') {
        const queued = voice?.submitAfterDictation?.((result) => {
          if (!result?.inserted) return;
          void submitQuickChat(null, { text: result.text });
        });
        if (queued) return;
      }
    }
    const draftText = snapshot?.text ?? chatText;
    const text = draftText.trim();
    if (!text) {
      setChatError('Enter a message.');
      return;
    }
    if (!sendModel?.model) {
      setChatError('Choose an available model.');
      return;
    }
    setSendingChat(true);
    setChatError('');
    try {
      await onSendMessage?.({
        chatId: thread.id,
        text: draftText,
        model: sendModel.model,
        variant: sendModel.variant,
      });
      chatTextRef.current = '';
      setChatText('');
      setChatError('');
      registerVoiceTarget?.(thread.id, null);
      setChatOpen(false);
    } catch (reason) {
      setChatError(reason?.message || 'Could not send message.');
    } finally {
      setSendingChat(false);
    }
  }

  return (
    <article
      ref={cardRef}
      className={'workspace-card' + (active ? ' current' : '') + (chatOpen ? ' chatting' : '')}
      role="button"
      tabIndex={0}
      aria-label={`Open thread: ${title}`}
      onClick={(event) => {
        if (
          event.target.closest(
            '.workspace-card-actions, .workspace-card-title-input, .workspace-card-generate, .workspace-card-send, .workspace-card-chat, .workspace-card-changes',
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
          <span
            className={
              'workspace-card-title' +
              (updating ? ' shimmer-text' : summaryRevealing ? ' thread-summary-text-reveal' : '')
            }
          >
            {title}
          </span>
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
            aria-label={`Update thread summary ${title}`}
            title={
              updating
                ? 'Updating thread summary…'
                : !canUpdate
                  ? 'Start a conversation before updating this thread summary'
                  : 'Update thread summary'
            }
            disabled={updating || !canUpdate}
            onClick={(event) => {
              event.stopPropagation();
              onUpdateThreadSummary?.(thread.id);
            }}
          >
            <RefreshCw size={11} aria-hidden="true" className={updating ? 'workspace-card-spin' : undefined} />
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
      <span
        className={
          'workspace-card-summary-title' +
          (updating ? ' shimmer-text' : summaryRevealing ? ' thread-summary-text-reveal' : '')
        }
        title={title}
      >
        {title}
      </span>
      {chatOpen ? (
        <form
          className="workspace-card-chat"
          onSubmit={submitQuickChat}
          onPointerDown={activateCardVoice}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          {voice && <ComposerDictationPill voice={voice} />}
          {voice && <VoiceNotice voice={voice} onOpenSettings={onOpenSettings} />}
          <textarea
            ref={chatInputRef}
            className="workspace-card-chat-input"
            rows={2}
            maxLength={64000}
            value={chatText}
            placeholder="Send a follow-up…"
            aria-label={'Message ' + title}
            disabled={sendingChat}
            readOnly={submitMode === 'pending'}
            onFocus={activateCardVoice}
            onChange={(event) => {
              if (submitMode === 'pending') return;
              setChatText(event.target.value);
              if (chatError) setChatError('');
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                if (voice && (voice.phase === 'recording' || voice.phase === 'starting' || voice.sendPending)) {
                  voice.cancel();
                  return;
                }
                if (!sendingChat) {
                  registerVoiceTarget?.(thread.id, null);
                  setChatOpen(false);
                }
                return;
              }
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.preventDefault();
                event.stopPropagation();
                void submitQuickChat(event);
              }
            }}
          />
          {chatError && (
            <span className="workspace-card-chat-error" role="alert">
              {chatError}
            </span>
          )}
          <div className="workspace-card-chat-actions">
            {voice && <ComposerVoice voice={voice} shortcutLabel={dictationShortcut} onOpenSettings={onOpenSettings} />}
            <span className="workspace-card-chat-spacer" />
            <button
              type="submit"
              className="workspace-card-chat-send"
              aria-label={dictationCopy?.label ?? 'Send message to ' + title}
              title={dictationCopy?.title ?? 'Send message to ' + title}
              aria-busy={submitMode === 'pending' || undefined}
              disabled={sendDisabled}
            >
              {sendingChat ? (
                <BrailleSpinner />
              ) : submitMode === 'pending' ? (
                <LoaderCircle size={13} className="voice-spin" />
              ) : (
                <ArrowUp size={13} strokeWidth={2.3} aria-hidden="true" />
              )}
            </button>
          </div>
        </form>
      ) : (
        <div className="workspace-card-summary-row">
          {summaryText ? (
            <div
              key={summaryIdentity}
              className={
                'workspace-card-summary' +
                (updating ? ' shimmer-text' : '') +
                (summaryRevealing ? ' thread-summary-text-reveal' : '')
              }
            >
              {summaryText}
            </div>
          ) : (
            <div className="workspace-card-summary-empty">
              <button
                type="button"
                className="workspace-card-generate"
                disabled={updating || !canUpdate}
                title={
                  updating
                    ? 'Updating thread summary…'
                    : !canUpdate
                      ? 'Start a conversation before updating this thread summary'
                      : 'Update thread summary'
                }
                onClick={(event) => {
                  event.stopPropagation();
                  onUpdateThreadSummary?.(thread.id);
                }}
              >
                <Sparkles size={12} aria-hidden="true" className={updating ? 'workspace-card-spin' : undefined} />
                {updating ? 'Updating thread summary…' : 'Update thread summary'}
              </button>
            </div>
          )}
        </div>
      )}
      <span className="workspace-card-foot">
        {changeView.empty ? (
          <span className="workspace-card-change-files">{changeView.filesLabel}</span>
        ) : (
          <button
            type="button"
            className="workspace-card-changes"
            aria-label={workspaceChangesButtonLabel(changeView)}
            title="View file changes"
            onClick={(event) => {
              event.stopPropagation();
              onOpenChanges?.(thread.id);
            }}
          >
            <span className="workspace-card-change-files">{changeView.filesLabel}</span>
            <span className="workspace-card-change-stats" aria-hidden="true">
              <span className="workspace-card-change-add">{changeView.additionsLabel}</span>
              <span className="workspace-card-change-del">{changeView.deletionsLabel}</span>
            </span>
          </button>
        )}
        <span className="workspace-card-foot-actions">
          <button
            type="button"
            className={'workspace-card-send' + (chatOpen ? ' open' : '')}
            aria-label={'Send message to ' + title}
            title="Send message"
            aria-expanded={chatOpen}
            onClick={toggleChat}
          >
            <MessageSquare size={11} aria-hidden="true" />
          </button>
        </span>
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
  onSendMessage,
  onPickFiles,
  onOpenSettings,
  registerVoiceInsert,
  onRenameThread,
  onRemoveThread,
  onUpdateThreadSummary,
  onOpenChanges,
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
  const cardVoiceTargetRef = useRef(null);
  const promptRef = useRef('');
  const attachmentsRef = useRef([]);
  const pickingRef = useRef(false);
  const registerCardVoiceTarget = useCallback((id, insert) => {
    if (insert) cardVoiceTargetRef.current = { id, insert };
    else if (cardVoiceTargetRef.current?.id === id) cardVoiceTargetRef.current = null;
  }, []);
  const threadIds = threads.map((thread) => thread.id).join('|');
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
      const cardTarget = cardVoiceTargetRef.current;
      if (cardTarget?.insert) {
        const inserted = cardTarget.insert(transcript);
        if (inserted?.inserted) return inserted;
      }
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
                models={models}
                defaultModel={defaultModel}
                defaultVariant={defaultVariant}
                onOpenThread={onOpenThread}
                onRenameThread={onRenameThread}
                onRemoveThread={onRemoveThread}
                onUpdateThreadSummary={onUpdateThreadSummary}
                onSendMessage={onSendMessage}
                onOpenChanges={onOpenChanges}
                voice={voice}
                dictationShortcut={dictationShortcut}
                onOpenSettings={onOpenSettings}
                registerVoiceTarget={registerCardVoiceTarget}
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
