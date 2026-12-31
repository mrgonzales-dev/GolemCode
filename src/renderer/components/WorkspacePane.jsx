import { useEffect, useRef, useState } from 'react';
import { Bot, Columns2, Compass, Maximize2, RefreshCw, Rows2, Trash2, X } from 'lucide-react';
import { paneSummaryView, paneTitle } from '../lib/workspacePanes.js';
import { PaneActivitySphere } from './icons/PaneActivitySphere.jsx';
import { ThreadPane } from './ThreadPane.jsx';

const ACTIVE_STATUSES = new Set(['running', 'waiting', 'resuming', 'compacting']);
const noop = () => {};

function StatusGlyph({ status }) {
  if (ACTIVE_STATUSES.has(status)) return <PaneActivitySphere className="workspace-pane-sphere" />;
  return <span className={'workspace-status-dot status-' + (status || 'idle')} aria-hidden="true" />;
}

function PaneActionButton({ label, title, className = '', disabled = false, onClick, children }) {
  return (
    <button
      type="button"
      className={'workspace-pane-action' + (className ? ' ' + className : '')}
      aria-label={label}
      title={title ?? label}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onClick?.(event);
      }}
    >
      {children}
    </button>
  );
}

export function WorkspacePane({
  pane,
  thread,
  active = false,
  project,
  snapshot,
  drafts,
  questionDrafts,
  voice,
  voiceActiveKey,
  dictationShortcut,
  onFocusPane,
  onSplitPane,
  onClosePane,
  onResetPane,
  onMaximizePane,
  onOpenSettings,
  onOpenFile,
  onRenameThread,
  onRemoveThread,
  onUpdateThreadSummary,
  onVoiceFocus,
  onError,
}) {
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [summaryOpenId, setSummaryOpenId] = useState(null);
  const confirmTimer = useRef(null);
  const blurSkipRef = useRef(false);
  const focusRequestedRef = useRef(false);

  useEffect(() => () => clearTimeout(confirmTimer.current), []);
  useEffect(() => {
    if (active) focusRequestedRef.current = false;
  }, [active]);

  const title = paneTitle(thread);
  const summaryOpen = Boolean(thread?.id) && summaryOpenId === thread.id;
  useEffect(() => {
    if (!summaryOpen) return undefined;
    const closeOutside = (event) => {
      if (
        event.target instanceof Element &&
        event.target.closest('.workspace-pane-summary-toggle, .workspace-pane-summary-dropdown')
      ) {
        return;
      }
      setSummaryOpenId(null);
    };
    const closeOnEscape = (event) => {
      if (event.key !== 'Escape') return;
      setSummaryOpenId(null);
      event.stopPropagation();
    };
    document.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [summaryOpen]);

  const editingTitle = thread?.title?.trim() || title;
  const agentCount = thread?.agents?.length ?? 0;
  const agentTitle = agentCount ? thread.agents.map((agent) => agent.title).join('\n') : undefined;
  const busy = Boolean(thread?.busy);
  const updating = Boolean(thread?.summaryRegenerating);
  const canUpdate = Boolean(thread?.summaryHasContext);
  const summaryView = paneSummaryView(thread);
  const focusable = !active;

  function focusPaneIfNeeded() {
    if (!focusable || focusRequestedRef.current) return;
    focusRequestedRef.current = true;
    onFocusPane?.(pane.id);
  }

  function skipHeaderAction(event) {
    return Boolean(event.target?.closest?.('.workspace-pane-actions, .workspace-pane-agents'));
  }

  function startRename(event) {
    event.stopPropagation();
    blurSkipRef.current = false;
    setSummaryOpenId(null);
    setDraftTitle(editingTitle);
    setEditing(true);
  }

  function commitRename() {
    if (blurSkipRef.current) {
      blurSkipRef.current = false;
      return;
    }
    if (!editing) return;
    blurSkipRef.current = true;
    setEditing(false);
    const next = draftTitle.trim();
    if (next && next !== thread.title) onRenameThread?.(thread.id, next);
  }

  function cancelRename() {
    blurSkipRef.current = true;
    setEditing(false);
  }

  function armDelete() {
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
  }

  const splitButtons = (
    <>
      <PaneActionButton
        label={`Split ${title} horizontally`}
        title="Split horizontally"
        onClick={() => onSplitPane?.(pane.id, 'horizontal')}
      >
        <Columns2 size={13} aria-hidden="true" />
      </PaneActionButton>
      <PaneActionButton
        label={`Split ${title} vertically`}
        title="Split vertically"
        onClick={() => onSplitPane?.(pane.id, 'vertical')}
      >
        <Rows2 size={13} aria-hidden="true" />
      </PaneActionButton>
    </>
  );

  return (
    <section
      className={'workspace-pane' + (active ? ' focused' : '')}
      aria-label={`${title} pane`}
      data-pane-id={pane.id}
      onPointerDownCapture={(event) => {
        if (skipHeaderAction(event)) return;
        focusPaneIfNeeded();
      }}
      onFocusCapture={(event) => {
        if (skipHeaderAction(event)) return;
        focusPaneIfNeeded();
      }}
    >
      <header className="workspace-pane-head">
        {thread ? (
          <>
            <span className="workspace-pane-glyph" aria-hidden="true">
              <StatusGlyph status={thread.status} />
            </span>
            {editing ? (
              <input
                autoFocus
                className="workspace-pane-title-input"
                aria-label={`Rename ${title}`}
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
              <button
                type="button"
                className="workspace-pane-title workspace-pane-summary-toggle"
                title={`${title} — click for summary, double-click to rename`}
                aria-expanded={summaryOpen}
                aria-controls={`pane-summary-${pane.id}`}
                onClick={(event) => {
                  if (event.detail > 1) return;
                  event.stopPropagation();
                  setSummaryOpenId((openId) => (openId === thread.id ? null : thread.id));
                }}
                onDoubleClick={startRename}
              >
                {title}
              </button>
            )}
            {agentCount > 0 && (
              <button
                type="button"
                className="workspace-pane-agents"
                aria-label={`${agentCount} ${agentCount === 1 ? 'agent' : 'agents'} on ${title}`}
                title={agentTitle ? `Agents: ${agentTitle}` : 'Open agents in focused view'}
                onClick={(event) => {
                  event.stopPropagation();
                  onMaximizePane?.(pane.id);
                }}
              >
                <Bot size={11} aria-hidden="true" />
                {agentCount}
              </button>
            )}
            <div className="workspace-pane-actions">
              <PaneActionButton
                label={`Update title and summary for ${title}`}
                title={
                  updating
                    ? 'Updating title & summary…'
                    : !canUpdate
                      ? 'Start a conversation before updating title & summary'
                      : 'Update title & summary'
                }
                disabled={updating || !canUpdate}
                onClick={() => onUpdateThreadSummary?.(thread.id)}
              >
                <RefreshCw size={12} aria-hidden="true" className={updating ? 'workspace-pane-spin' : undefined} />
              </PaneActionButton>
              {splitButtons}
              <PaneActionButton
                label={`Maximize ${title}`}
                title="Maximize pane"
                onClick={() => onMaximizePane?.(pane.id)}
              >
                <Maximize2 size={12} aria-hidden="true" />
              </PaneActionButton>
              <PaneActionButton
                label={confirming ? `Confirm delete ${title}` : `Delete ${title}`}
                title={
                  busy
                    ? 'Stop the running thread before deleting it'
                    : confirming
                      ? 'Click again to delete'
                      : 'Delete thread'
                }
                className={confirming ? 'confirm' : ''}
                disabled={busy}
                onClick={armDelete}
              >
                {confirming ? 'Delete?' : <Trash2 size={12} aria-hidden="true" />}
              </PaneActionButton>
              <PaneActionButton label={`Close pane ${title}`} title="Close pane" onClick={() => onClosePane?.(pane.id)}>
                <X size={13} aria-hidden="true" />
              </PaneActionButton>
            </div>
          </>
        ) : (
          <>
            <span className="workspace-pane-title placeholder" title="New thread">
              New thread
            </span>
            <div className="workspace-pane-actions">
              {splitButtons}
              <PaneActionButton label="Close new thread pane" title="Close pane" onClick={() => onClosePane?.(pane.id)}>
                <X size={13} aria-hidden="true" />
              </PaneActionButton>
            </div>
          </>
        )}
      </header>
      {thread && summaryOpen && (
        <div
          className="workspace-pane-summary-dropdown"
          id={`pane-summary-${pane.id}`}
          role="dialog"
          aria-label={`Summary for ${title}`}
        >
          <div className="workspace-pane-summary-head">
            <Compass size={13} aria-hidden="true" />
            <span>Summary</span>
            {summaryView.updated && (
              <span className="workspace-pane-summary-updated">
                Updated {new Date(summaryView.updated).toLocaleString()}
              </span>
            )}
          </div>
          <div className="workspace-pane-summary-body" role="status" aria-live="polite">
            {summaryView.title && <h2 className="workspace-pane-summary-title">{summaryView.title}</h2>}
            {summaryView.text && <p className="workspace-pane-summary-text">{summaryView.text}</p>}
            {!summaryView.text && summaryView.status === 'loading' && (
              <p className="workspace-pane-summary-placeholder shimmer-text">{summaryView.message}</p>
            )}
            {!summaryView.text && summaryView.status === 'error' && (
              <p className="workspace-pane-summary-placeholder workspace-pane-summary-error">{summaryView.message}</p>
            )}
            {!summaryView.text && summaryView.status === 'empty' && (
              <p className="workspace-pane-summary-placeholder">{summaryView.message}</p>
            )}
          </div>
        </div>
      )}
      <div className="thread-pane-host">
        <ThreadPane
          snapshot={snapshot}
          thread={thread}
          mode="pane"
          targetId={thread?.id ?? null}
          paneId={pane.id}
          paneSelection={pane.selection ?? null}
          project={project}
          draftKey={thread?.id ?? pane.id}
          drafts={drafts}
          questionDrafts={questionDrafts}
          voice={voice}
          voiceKey={thread?.id ?? pane.id}
          voiceActive={voiceActiveKey === (thread?.id ?? pane.id)}
          onVoiceFocus={onVoiceFocus}
          dictationShortcut={dictationShortcut}
          onOpenSettings={onOpenSettings}
          onOpenFile={onOpenFile}
          onFocus={focusPaneIfNeeded}
          onClear={thread ? () => onResetPane?.(pane.id) : noop}
          onError={onError}
        />
      </div>
    </section>
  );
}
