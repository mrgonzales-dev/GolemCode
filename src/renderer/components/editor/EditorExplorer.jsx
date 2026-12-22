import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import { IconButton } from '../IconButton.jsx';

const api = window.golem;

function ExplorerRows({
  entries,
  depth,
  expanded,
  loading,
  entriesByPath,
  errorsByPath,
  activePath,
  onToggleDirectory,
  onOpenFile,
}) {
  return entries.map((entry) => {
    if (entry.kind === 'directory') {
      const isExpanded = expanded.has(entry.path);
      const isLoading = loading.has(entry.path);
      const children = entriesByPath[entry.path];
      const error = errorsByPath[entry.path];
      return (
        <div key={entry.path} className="editor-explorer-group">
          <button
            type="button"
            className="editor-explorer-row editor-explorer-dir"
            style={{ paddingLeft: 10 + depth * 12 }}
            aria-expanded={isExpanded}
            onClick={() => onToggleDirectory(entry)}
          >
            {isExpanded ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
            <span className="editor-explorer-name">{entry.name}</span>
          </button>
          {isExpanded && error && (
            <div
              className="editor-explorer-error editor-explorer-dir-error"
              style={{ paddingLeft: 10 + (depth + 1) * 12 }}
              role="alert"
            >
              {error}
            </div>
          )}
          {isExpanded && !error && !isLoading && Array.isArray(children) && (
            <ExplorerRows
              entries={children}
              depth={depth + 1}
              expanded={expanded}
              loading={loading}
              entriesByPath={entriesByPath}
              errorsByPath={errorsByPath}
              activePath={activePath}
              onToggleDirectory={onToggleDirectory}
              onOpenFile={onOpenFile}
            />
          )}
        </div>
      );
    }
    if (entry.kind !== 'file') return null;
    const active = entry.path === activePath;
    return (
      <button
        key={entry.path}
        type="button"
        className={'editor-explorer-row editor-explorer-file' + (active ? ' active' : '')}
        style={{ paddingLeft: 10 + depth * 12 }}
        title={entry.path}
        aria-current={active ? 'true' : undefined}
        onClick={() => onOpenFile(entry.path)}
      >
        <span className="editor-explorer-name">{entry.name}</span>
      </button>
    );
  });
}

export function EditorExplorer({ projectId, projectTitle, activePath, onOpenFile }) {
  const [entriesByPath, setEntriesByPath] = useState({});
  const [expanded, setExpanded] = useState(() => new Set());
  const [loading, setLoading] = useState(() => new Set());
  const [errorsByPath, setErrorsByPath] = useState({});
  const [error, setError] = useState('');
  const [refreshToken, setRefreshToken] = useState(0);
  const generationRef = useRef(0);
  const loadKey = `${projectId ?? ''}:${refreshToken}`;
  const [trackedLoadKey, setTrackedLoadKey] = useState(loadKey);

  if (trackedLoadKey !== loadKey) {
    setTrackedLoadKey(loadKey);
    setEntriesByPath({});
    setExpanded(new Set());
    setLoading(new Set());
    setErrorsByPath({});
    setError('');
  }

  useEffect(() => {
    const generation = ++generationRef.current;
    api.editor
      .list('')
      .then((result) => {
        if (generation !== generationRef.current) return;
        setEntriesByPath({ '': Array.isArray(result?.entries) ? result.entries : [] });
      })
      .catch((reason) => {
        if (generation !== generationRef.current) return;
        setError(reason?.message || 'Could not list files.');
      });
    return () => {
      if (generation === generationRef.current) generationRef.current += 1;
    };
  }, [projectId, refreshToken]);

  const toggleDirectory = (entry) => {
    const path = entry.path;
    const wasExpanded = expanded.has(path);
    setExpanded((previous) => {
      const next = new Set(previous);
      if (wasExpanded) next.delete(path);
      else next.add(path);
      return next;
    });
    if (wasExpanded) return;
    if (Object.prototype.hasOwnProperty.call(entriesByPath, path)) return;
    const generation = generationRef.current;
    setLoading((previous) => new Set(previous).add(path));
    setErrorsByPath((previous) => {
      if (!Object.prototype.hasOwnProperty.call(previous, path)) return previous;
      const next = { ...previous };
      delete next[path];
      return next;
    });
    api.editor
      .list(path)
      .then((result) => {
        if (generation !== generationRef.current) return;
        setEntriesByPath((previous) => ({
          ...previous,
          [path]: Array.isArray(result?.entries) ? result.entries : [],
        }));
      })
      .catch((reason) => {
        if (generation !== generationRef.current) return;
        setErrorsByPath((previous) => ({
          ...previous,
          [path]: reason?.message || 'Could not list this folder.',
        }));
      })
      .finally(() => {
        if (generation !== generationRef.current) return;
        setLoading((previous) => {
          const next = new Set(previous);
          next.delete(path);
          return next;
        });
      });
  };

  const rootEntries = entriesByPath[''];
  const hasRoot = Array.isArray(rootEntries);

  return (
    <aside className="editor-explorer" aria-label="File explorer">
      <div className="editor-explorer-head">
        <span className="editor-explorer-title">{projectTitle || 'Files'}</span>
        <IconButton
          label="Refresh files"
          className="editor-explorer-refresh"
          onClick={() => setRefreshToken((value) => value + 1)}
        >
          <RefreshCw size={12} aria-hidden="true" />
        </IconButton>
      </div>
      <div className="editor-explorer-tree">
        {error && (
          <div className="editor-explorer-error" role="alert">
            {error}
          </div>
        )}
        {!error && hasRoot && rootEntries.length === 0 && (
          <div className="editor-explorer-empty">No files in this project.</div>
        )}
        {!error && hasRoot && rootEntries.length > 0 && (
          <ExplorerRows
            entries={rootEntries}
            depth={0}
            expanded={expanded}
            loading={loading}
            entriesByPath={entriesByPath}
            errorsByPath={errorsByPath}
            activePath={activePath}
            onToggleDirectory={toggleDirectory}
            onOpenFile={onOpenFile}
          />
        )}
      </div>
    </aside>
  );
}
