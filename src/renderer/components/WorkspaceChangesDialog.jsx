import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { nextFocusIndex } from '../lib/dialogFocus.js';
import { nodeChangesView } from '../lib/nodeChanges.js';
import { IconButton } from './IconButton.jsx';
import { ToolDiff } from './ToolDiff.jsx';

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const defaultLoadChanges = (id) => window.golem.workspaceChanges(id);

export function WorkspaceChangesDialog({
  threadId,
  threadTitle = '',
  signature = '',
  onClose,
  returnFocusRef,
  loadChanges = defaultLoadChanges,
}) {
  const [details, setDetails] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [threadKey, setThreadKey] = useState(threadId);
  const loadKey = `${threadId ?? ''}:${signature}:${attempt}`;
  const [loadingKey, setLoadingKey] = useState(null);
  const loading = loadingKey !== loadKey;
  const panel = useRef(null);
  const opener = useRef(null);
  const backdropPress = useRef(false);
  const requestId = useRef(0);

  if (threadKey !== threadId) {
    setThreadKey(threadId);
    setDetails(null);
    setError('');
  }

  useEffect(() => {
    const root = document.getElementById('root');
    opener.current =
      returnFocusRef?.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    if (root) root.inert = true;
    panel.current?.focus();
    return () => {
      if (root) root.inert = false;
      opener.current?.focus?.();
    };
  }, [returnFocusRef]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const elements = [...(panel.current?.querySelectorAll(FOCUSABLE) ?? [])].filter(
        (element) => element.getClientRects().length > 0,
      );
      if (!elements.length) {
        event.preventDefault();
        panel.current?.focus();
        return;
      }
      const next = nextFocusIndex(elements.length, elements.indexOf(document.activeElement), event.shiftKey);
      event.preventDefault();
      elements[next]?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    const id = ++requestId.current;
    loadChanges(threadId)
      .then((value) => {
        if (cancelled || id !== requestId.current) return;
        setDetails(value);
        setError('');
        setLoadingKey(loadKey);
      })
      .catch((reason) => {
        if (cancelled || id !== requestId.current) return;
        setError(reason?.message || 'Could not load file changes.');
        setLoadingKey(loadKey);
      });
    return () => {
      cancelled = true;
    };
  }, [loadKey, threadId, loadChanges]);

  const view = details ? nodeChangesView(details) : null;
  const headerTitle = view?.title ?? (threadTitle || 'Untitled thread');
  const retry = () => {
    setError('');
    setAttempt((value) => value + 1);
  };

  return createPortal(
    <div
      className="settings-viewport changes-viewport"
      onPointerDown={(event) => {
        backdropPress.current = event.target === event.currentTarget;
      }}
      onPointerUp={(event) => {
        if (event.target !== event.currentTarget) backdropPress.current = false;
      }}
      onClick={(event) => {
        if (backdropPress.current && event.target === event.currentTarget) onClose();
        backdropPress.current = false;
      }}
    >
      <div
        ref={panel}
        className="changes-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="changes-title"
        tabIndex={-1}
      >
        <header className="changes-header">
          <div className="changes-title">
            <span className="changes-title-separator" aria-hidden="true">
              /
            </span>
            <h2 id="changes-title">File changes</h2>
            <span className="changes-thread-title">{headerTitle}</span>
          </div>
          <div className="changes-controls">
            <IconButton label="Close file changes" className="changes-close" onClick={onClose}>
              <X size={16} aria-hidden="true" />
            </IconButton>
          </div>
        </header>
        <div className="changes-scroll">
          {error && !details ? (
            <div className="changes-state" role="alert">
              <h3>Could not load file changes</h3>
              <p>{error}</p>
              <button type="button" className="changes-retry" onClick={retry}>
                Retry
              </button>
            </div>
          ) : loading && !details ? (
            <div className="changes-state" role="status">
              <p>Loading file changes…</p>
            </div>
          ) : view ? (
            <>
              {error ? (
                <div className="changes-error" role="alert">
                  <span>{error}</span>
                  <button type="button" className="changes-retry" onClick={retry}>
                    Retry
                  </button>
                </div>
              ) : null}
              {view.summary.empty ? (
                <div className="changes-state">
                  <p>No file changes</p>
                </div>
              ) : (
                <>
                  <div className="changes-summary">
                    <span className="changes-summary-files">{view.summary.filesLabel}</span>
                    <span className="changes-summary-stats" aria-hidden="true">
                      <span className="changes-add">{view.summary.additionsLabel}</span>
                      <span className="changes-del">{view.summary.deletionsLabel}</span>
                    </span>
                  </div>
                  <div className="changes-files">
                    {view.files.map((file) => (
                      <section key={file.key} className="changes-file">
                        <header className="changes-file-head">
                          <span className="changes-file-path" title={file.path || file.displayPath}>
                            {file.displayPath}
                          </span>
                          <span
                            className="changes-file-stats"
                            aria-label={`${file.additions} additions, ${file.deletions} deletions`}
                          >
                            <span aria-hidden="true" className="changes-add">
                              {file.additionsLabel}
                            </span>
                            <span aria-hidden="true" className="changes-del">
                              {file.deletionsLabel}
                            </span>
                          </span>
                        </header>
                        {file.changes.map((change) => (
                          <div key={change.key} className="changes-change">
                            <div className="changes-change-head">
                              <span className={`changes-source source-${change.sourceKind}`}>{change.sourceTitle}</span>
                              <span className="changes-tool">{change.toolName}</span>
                              <span
                                className="changes-change-stats"
                                aria-label={`${change.additions} additions, ${change.deletions} deletions`}
                              >
                                <span aria-hidden="true" className="changes-add">
                                  {change.additionsLabel}
                                </span>
                                <span aria-hidden="true" className="changes-del">
                                  {change.deletionsLabel}
                                </span>
                              </span>
                            </div>
                            {change.hasDiff ? (
                              <ToolDiff
                                diff={{
                                  path: '',
                                  additions: change.additions,
                                  deletions: change.deletions,
                                  lines: change.lines,
                                }}
                                stat={false}
                                showHead={false}
                              />
                            ) : (
                              <p className="changes-no-diff">Diff unavailable for this change</p>
                            )}
                          </div>
                        ))}
                      </section>
                    ))}
                  </div>
                </>
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}
