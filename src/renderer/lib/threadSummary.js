export const SUMMARY_EMPTY_MESSAGE = 'Summary appears after the first reply.';
export const SUMMARY_LOADING_MESSAGE = 'Reading this thread…';
export const SUMMARY_ERROR_MESSAGE = 'Could not summarize this thread.';

export function summarySectionView({
  summary = '',
  summaryUpdated = null,
  summaryRegenerating = false,
  hasContext = true,
  error = '',
} = {}) {
  const text = typeof summary === 'string' ? summary.trim() : '';
  const updated = Number.isFinite(summaryUpdated) ? summaryUpdated : null;
  const loading = Boolean(summaryRegenerating);
  const status = loading && !text ? 'loading' : text ? 'ready' : error ? 'error' : 'empty';
  const canRegenerate = Boolean(hasContext) && !loading;
  const buttonLabel = loading ? 'Regenerating summary' : 'Regenerate summary';
  const buttonTitle = loading
    ? 'Regenerating summary…'
    : !hasContext
      ? 'Start a conversation before summarizing'
      : 'Regenerate summary';
  const message =
    status === 'loading'
      ? SUMMARY_LOADING_MESSAGE
      : status === 'error'
        ? error || SUMMARY_ERROR_MESSAGE
        : status === 'empty'
          ? SUMMARY_EMPTY_MESSAGE
          : '';
  return {
    status,
    text,
    updated,
    loading,
    canRegenerate,
    buttonLabel,
    buttonTitle,
    message,
  };
}

export function summaryRevealTransition(prev, { regenerating = false, identity = '', text = '' } = {}) {
  const base = prev && typeof prev === 'object' ? prev : { observing: false, snapshot: null, revealId: null };
  let state;
  if (regenerating) {
    state = { observing: true, snapshot: identity, revealId: null };
  } else if (base.observing) {
    state = { observing: false, snapshot: null, revealId: text ? identity : null };
  } else {
    state = { observing: false, snapshot: null, revealId: base.revealId ?? null };
  }
  const revealing = !regenerating && Boolean(text && identity === state.revealId);
  return { state, revealing };
}

export function titleSectionView({ title = '', titleRegenerating = false, hasContext = true } = {}) {
  const text = typeof title === 'string' ? title.trim() : '';
  const loading = Boolean(titleRegenerating);
  return {
    text,
    loading,
    canRegenerate: Boolean(hasContext) && !loading,
    buttonLabel: loading ? 'Regenerating title' : 'Regenerate title',
    buttonTitle: loading
      ? 'Regenerating title…'
      : hasContext
        ? 'Regenerate title'
        : 'This chat needs a completed assistant reply before it can regenerate a title.',
  };
}
