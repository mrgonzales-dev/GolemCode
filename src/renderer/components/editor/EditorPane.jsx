import { useEffect, useRef, useState } from 'react';
import { CircleAlert, FileCode2, X } from 'lucide-react';
import { IconButton } from '../IconButton.jsx';
import {
  activeEditorTab,
  activateEditorTab,
  closeEditorTab,
  languageLabel,
  openEditorTab,
  splitEditorText,
} from '../../lib/editorModel.js';
import { CodeEditor } from './CodeEditor.jsx';
import { EditorExplorer } from './EditorExplorer.jsx';
import { EditorStatusBar } from './EditorStatusBar.jsx';
import { EditorTabs } from './EditorTabs.jsx';

const api = window.golem;

function EditorPlaceholder({ kind }) {
  const message =
    kind === 'binary' ? 'Binary file — cannot be displayed.' : 'File is too large to open in the viewer (limit 2 MB).';
  return (
    <div className="editor-placeholder">
      <FileCode2 size={22} aria-hidden="true" />
      <p>{message}</p>
    </div>
  );
}

function EditorEmpty() {
  return (
    <div className="editor-empty">
      <FileCode2 size={22} aria-hidden="true" />
      <p className="editor-empty-title">No file open</p>
      <p className="editor-empty-hint">Choose a file from the explorer or click a path in a tool diff.</p>
    </div>
  );
}

export function EditorPane({ open, projectId, projectTitle, request }) {
  const sessionsRef = useRef(new Map());
  const [editorStateCache] = useState(() => new Map());
  const opTokensRef = useRef(new Map());
  const opSeqRef = useRef(0);
  const projectIdRef = useRef(projectId);
  const openRef = useRef(open);
  const codeControllerRef = useRef(null);
  const revealSeqRef = useRef(0);
  const requestHandled = useRef(null);
  const cursorByKeyRef = useRef(new Map());

  const [session, setSession] = useState(() => ({ tabs: [], activePath: null }));
  const [docs, setDocs] = useState({});
  const [reveal, setReveal] = useState({ line: null, token: 0 });
  const [cursor, setCursor] = useState({ line: 1, column: 1 });
  const [banner, setBanner] = useState(null);
  const [explorerOpen, setExplorerOpen] = useState(true);

  useEffect(() => {
    projectIdRef.current = projectId;
    let entry = sessionsRef.current.get(projectId);
    if (!entry) {
      entry = { session: { tabs: [], activePath: null }, docs: {} };
      sessionsRef.current.set(projectId, entry);
    }
    setSession(entry.session);
    setDocs(entry.docs);
    setBanner(null);
    const tab = activeEditorTab(entry.session);
    setCursor(cursorByKeyRef.current.get(`${projectId}:${tab?.path}`) || { line: 1, column: 1 });
  }, [projectId]);

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  function commitEntry(targetProjectId, entry) {
    sessionsRef.current.set(targetProjectId, entry);
    if (projectIdRef.current === targetProjectId) {
      setSession(entry.session);
      setDocs(entry.docs);
    }
  }

  function operationKey(targetProjectId, path) {
    return `${targetProjectId ?? ''}:${path}`;
  }

  function beginOperation(targetProjectId, path) {
    const token = ++opSeqRef.current;
    opTokensRef.current.set(operationKey(targetProjectId, path), token);
    return token;
  }

  function isLatestOperation(targetProjectId, path, token) {
    return opTokensRef.current.get(operationKey(targetProjectId, path)) === token;
  }

  function focusEditor() {
    requestAnimationFrame(() => {
      if (!openRef.current) return;
      codeControllerRef.current?.requestMeasure?.();
      codeControllerRef.current?.focus?.();
    });
  }

  function createDoc(file) {
    if (file.kind === 'text') {
      const { text, eol } = splitEditorText(file.content);
      return { kind: 'text', text, eol, mtimeMs: file.mtimeMs, revision: 1 };
    }
    return { kind: file.kind, mtimeMs: file.mtimeMs };
  }

  async function openPath(rawPath, { line = null } = {}) {
    if (!rawPath) return;
    const targetProjectId = projectId;
    const token = beginOperation(targetProjectId, rawPath);
    let file;
    try {
      file = await api.editor.read(rawPath);
    } catch (reason) {
      if (!isLatestOperation(targetProjectId, rawPath, token)) return;
      if (projectIdRef.current === targetProjectId) setBanner(reason?.message || 'Could not open file.');
      return;
    }
    if (!isLatestOperation(targetProjectId, rawPath, token)) return;
    const current = sessionsRef.current.get(targetProjectId) ?? {
      session: { tabs: [], activePath: null },
      docs: {},
    };
    const existingDoc = current.docs[file.path];
    let nextSession = openEditorTab(current.session, { path: file.path, kind: file.kind });
    const nextDocs = { ...current.docs };
    const changedKind = Boolean(existingDoc && existingDoc.kind !== file.kind);
    const textChanged = existingDoc?.kind === 'text' && file.kind === 'text' && file.mtimeMs !== existingDoc.mtimeMs;
    if (!existingDoc) {
      nextDocs[file.path] = createDoc(file);
    } else if (changedKind) {
      nextDocs[file.path] = createDoc(file);
      editorStateCache.delete(`${targetProjectId}:${file.path}`);
      nextSession = {
        ...nextSession,
        tabs: nextSession.tabs.map((tab) => (tab.path === file.path ? { ...tab, kind: file.kind } : tab)),
      };
    } else if (textChanged) {
      const { text, eol } = splitEditorText(file.content);
      nextDocs[file.path] = {
        ...existingDoc,
        text,
        eol,
        mtimeMs: file.mtimeMs,
        revision: existingDoc.revision + 1,
      };
      editorStateCache.delete(`${targetProjectId}:${file.path}`);
    }
    commitEntry(targetProjectId, { session: nextSession, docs: nextDocs });
    if (projectIdRef.current === targetProjectId) {
      setBanner(null);
      const savedCursor = cursorByKeyRef.current.get(`${targetProjectId}:${file.path}`) || { line: 1, column: 1 };
      setCursor(line > 0 ? { line: Math.max(1, line), column: 1 } : savedCursor);
      const nextRevealToken = ++revealSeqRef.current;
      setReveal({ line: line > 0 ? line : null, token: nextRevealToken });
      if (nextDocs[file.path]?.kind === 'text') focusEditor();
    }
  }

  async function refreshActiveTab(targetProjectId, targetPath) {
    const initialEntry = sessionsRef.current.get(targetProjectId);
    if (!initialEntry) return;
    const initialDoc = initialEntry.docs[targetPath];
    if (initialDoc?.kind !== 'text') return;
    const startMtime = initialDoc.mtimeMs;
    const token = beginOperation(targetProjectId, targetPath);
    let file;
    try {
      file = await api.editor.read(targetPath);
    } catch {
      return;
    }
    if (!isLatestOperation(targetProjectId, targetPath, token)) return;
    const entry = sessionsRef.current.get(targetProjectId);
    if (!entry) return;
    const tab = entry.session.tabs.find((item) => item.path === targetPath);
    const doc = entry.docs[targetPath];
    if (!tab || doc?.kind !== 'text' || doc.mtimeMs !== startMtime) return;
    if (file.kind === 'text') {
      if (file.mtimeMs === doc.mtimeMs) return;
      const { text, eol } = splitEditorText(file.content);
      const nextDocs = {
        ...entry.docs,
        [targetPath]: {
          ...doc,
          text,
          eol,
          mtimeMs: file.mtimeMs,
          revision: doc.revision + 1,
        },
      };
      editorStateCache.delete(`${targetProjectId}:${targetPath}`);
      cursorByKeyRef.current.set(`${targetProjectId}:${targetPath}`, { line: 1, column: 1 });
      commitEntry(targetProjectId, { session: entry.session, docs: nextDocs });
      if (projectIdRef.current === targetProjectId && entry.session.activePath === targetPath) {
        setCursor({ line: 1, column: 1 });
      }
      return;
    }
    const nextSession = {
      ...entry.session,
      tabs: entry.session.tabs.map((item) => (item.path === targetPath ? { ...item, kind: file.kind } : item)),
    };
    const nextDocs = { ...entry.docs, [targetPath]: { kind: file.kind, mtimeMs: file.mtimeMs } };
    editorStateCache.delete(`${targetProjectId}:${targetPath}`);
    commitEntry(targetProjectId, { session: nextSession, docs: nextDocs });
  }

  function removeTab(targetProjectId, targetPath) {
    const entry = sessionsRef.current.get(targetProjectId);
    if (!entry) return;
    const wasActive = entry.session.activePath === targetPath;
    const nextSession = closeEditorTab(entry.session, targetPath);
    if (nextSession === entry.session) return;
    const nextDocs = { ...entry.docs };
    delete nextDocs[targetPath];
    editorStateCache.delete(`${targetProjectId}:${targetPath}`);
    opTokensRef.current.delete(`${targetProjectId}:${targetPath}`);
    cursorByKeyRef.current.delete(`${targetProjectId}:${targetPath}`);
    commitEntry(targetProjectId, { session: nextSession, docs: nextDocs });
    if (projectIdRef.current === targetProjectId && wasActive) {
      setBanner(null);
      const nextTab = activeEditorTab(nextSession);
      const nextDoc = nextTab ? nextDocs[nextTab.path] : null;
      setCursor(cursorByKeyRef.current.get(`${targetProjectId}:${nextTab?.path}`) || { line: 1, column: 1 });
      if (nextTab && nextTab.kind === 'text' && nextDoc?.kind === 'text') focusEditor();
    }
  }

  function closePath(path) {
    removeTab(projectIdRef.current, path);
  }

  function closeActive() {
    const entry = sessionsRef.current.get(projectIdRef.current);
    const tab = activeEditorTab(entry?.session);
    if (tab) closePath(tab.path);
  }

  function selectTab(path) {
    const targetProjectId = projectIdRef.current;
    const entry = sessionsRef.current.get(targetProjectId);
    if (!entry) return;
    const nextSession = activateEditorTab(entry.session, path);
    if (nextSession === entry.session) return;
    commitEntry(targetProjectId, { session: nextSession, docs: entry.docs });
    const tab = nextSession.tabs.find((item) => item.path === path);
    const doc = entry.docs[path];
    setBanner(null);
    setCursor(cursorByKeyRef.current.get(`${targetProjectId}:${path}`) || { line: 1, column: 1 });
    if (tab?.kind === 'text' && doc?.kind === 'text') focusEditor();
  }

  function handleCursorChange(next) {
    if (!next) return;
    const active = activeEditorTab(sessionsRef.current.get(projectId)?.session);
    if (active) cursorByKeyRef.current.set(`${projectId}:${active.path}`, next);
    setCursor(next);
  }

  function handleKeyDown(event) {
    if (event.defaultPrevented) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    if (event.key.toLowerCase() === 'w') {
      event.preventDefault();
      event.stopPropagation();
      closeActive();
    }
  }

  const activeTab = activeEditorTab(session);
  const activeDoc = activeTab ? docs[activeTab.path] : null;
  const isTextTab = Boolean(activeTab && activeTab.kind === 'text' && activeDoc?.kind === 'text');
  const activeTabPath = activeTab?.path ?? null;
  const activeTabKind = activeTab?.kind ?? null;
  const activeDocKind = activeDoc?.kind ?? null;

  useEffect(() => {
    if (!request || request.id === requestHandled.current) return;
    requestHandled.current = request.id;
    void openPath(request.path, { line: request.line ?? null });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- handle each editor request once when its id changes
  }, [request]);

  useEffect(() => {
    if (!open) return undefined;
    const frame = requestAnimationFrame(() => {
      codeControllerRef.current?.requestMeasure?.();
      codeControllerRef.current?.focus?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open || !activeTabPath || activeTabKind !== 'text' || activeDocKind !== 'text') return undefined;
    void refreshActiveTab(projectId, activeTabPath);
    const onWindowFocus = () => {
      void refreshActiveTab(projectId, activeTabPath);
    };
    window.addEventListener('focus', onWindowFocus);
    return () => window.removeEventListener('focus', onWindowFocus);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refresh the active text tab when it changes or on window refocus
  }, [open, projectId, activeTabPath, activeTabKind, activeDocKind]);

  return (
    <section className="editor-pane" hidden={!open} aria-label="Code viewer" onKeyDown={handleKeyDown}>
      <EditorTabs
        tabs={session.tabs}
        activePath={session.activePath}
        onSelect={selectTab}
        onClose={closePath}
        explorerOpen={explorerOpen}
        onToggleExplorer={() => setExplorerOpen((value) => !value)}
      />
      <div className="editor-body">
        {explorerOpen && (
          <EditorExplorer
            projectId={projectId}
            projectTitle={projectTitle}
            activePath={activeTab?.path ?? null}
            onOpenFile={(path) => void openPath(path)}
          />
        )}
        <div className="editor-column">
          <div className="editor-stage">
            {isTextTab ? (
              <CodeEditor
                documentKey={`${projectId}:${activeTab.path}`}
                initialText={activeDoc.text}
                revision={activeDoc.revision}
                languagePath={activeTab.path}
                reveal={reveal}
                stateCache={editorStateCache}
                controllerRef={codeControllerRef}
                onCursorChange={handleCursorChange}
              />
            ) : activeTab ? (
              <EditorPlaceholder kind={activeDoc?.kind ?? activeTab.kind} />
            ) : (
              <EditorEmpty />
            )}
          </div>
          {banner && (
            <div className="editor-banner" role="alert">
              <CircleAlert size={13} aria-hidden="true" />
              <span className="editor-banner-message">{banner}</span>
              <IconButton label="Dismiss error" className="editor-banner-dismiss" onClick={() => setBanner(null)}>
                <X size={12} aria-hidden="true" />
              </IconButton>
            </div>
          )}
          <EditorStatusBar
            path={activeTab?.path || ''}
            line={isTextTab ? cursor.line : undefined}
            column={isTextTab ? cursor.column : undefined}
            language={activeTab ? languageLabel(activeTab.path) : ''}
            eol={isTextTab ? activeDoc.eol : null}
            readOnly={Boolean(activeTab)}
          />
        </div>
      </div>
    </section>
  );
}
