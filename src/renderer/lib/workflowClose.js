// True when any cached workflow document has local edits that have not been
// saved. Mirrors the dirty predicate the old beforeunload guard used.
export function hasUnsavedWorkflowEdits(docs) {
  return Object.values(docs ?? {}).some((doc) => doc && ((doc.dirty && !doc.runId) || doc.edited));
}
