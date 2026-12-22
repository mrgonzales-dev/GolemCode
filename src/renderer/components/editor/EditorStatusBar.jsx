export function EditorStatusBar({ path, line, column, language, eol, readOnly = false }) {
  return (
    <footer className="editor-status">
      <span className="editor-status-path">{path || '—'}</span>
      <span className="editor-status-meta">
        {typeof line === 'number' && <span>{`Ln ${line}, Col ${typeof column === 'number' ? column : 1}`}</span>}
        {language ? <span>{language}</span> : null}
        {readOnly ? <span>Read-only</span> : null}
        {eol === '\r\n' ? <span>CRLF</span> : eol === '\n' ? <span>LF</span> : null}
        <span>UTF-8</span>
      </span>
    </footer>
  );
}
