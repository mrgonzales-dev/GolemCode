export function workspaceChangesView(changes = {}) {
  const count = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);
  const files = count(changes?.files);
  const additions = count(changes?.additions);
  const deletions = count(changes?.deletions);
  const empty = files === 0 && additions === 0 && deletions === 0;
  const filesLabel = empty ? 'No file changes' : `${files} ${files === 1 ? 'file' : 'files'} changed`;
  return {
    empty,
    filesLabel,
    additionsLabel: empty ? '' : `+${additions}`,
    deletionsLabel: empty ? '' : `-${deletions}`,
    ariaLabel: empty
      ? 'No file changes'
      : `${filesLabel}, ${additions} ${additions === 1 ? 'addition' : 'additions'}, ${deletions} ${
          deletions === 1 ? 'deletion' : 'deletions'
        }`,
  };
}

export function workspaceChangesButtonLabel(view = {}) {
  return `${view.ariaLabel ?? 'No file changes'}, view file changes`;
}
