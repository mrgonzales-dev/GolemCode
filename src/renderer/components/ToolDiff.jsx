function DiffStat({ additions, deletions }) {
  return (
    <span className="tool-diff-stat" role="group" aria-label={`${additions} additions, ${deletions} deletions`}>
      <span aria-hidden="true" className="tool-diff-add">
        +{additions}
      </span>
      <span aria-hidden="true" className="tool-diff-del">
        -{deletions}
      </span>
    </span>
  );
}

export function ToolDiff({ diff, stat = true, showHead = true, onOpenFile, revealLine = 1 }) {
  return (
    <div className="tool-diff">
      {showHead && (
        <div className="tool-diff-head">
          {diff.path &&
            (onOpenFile ? (
              <button
                type="button"
                className="tool-diff-path tool-diff-path-button"
                title={diff.path}
                aria-label={`Open ${diff.path} in editor`}
                onClick={() => onOpenFile(diff.path, { line: revealLine })}
              >
                {diff.path}
              </button>
            ) : (
              <span className="tool-diff-path" title={diff.path}>
                {diff.path}
              </span>
            ))}
          {stat && <DiffStat additions={diff.additions} deletions={diff.deletions} />}
        </div>
      )}
      <div className="tool-diff-body">
        {diff.lines.map((line, index) =>
          line.type === 'hunk' ? (
            <div key={index} className="tool-diff-line hunk">
              {line.text}
            </div>
          ) : (
            <div key={index} className={`tool-diff-line ${line.type}`}>
              <span className="tool-diff-num" aria-hidden="true">
                {line.oldLine ?? ''}
              </span>
              <span className="tool-diff-num" aria-hidden="true">
                {line.newLine ?? ''}
              </span>
              <span className="tool-diff-sign" aria-hidden="true">
                {line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}
              </span>
              <span className="tool-diff-code">{line.text || ' '}</span>
            </div>
          ),
        )}
      </div>
    </div>
  );
}

export { DiffStat };
