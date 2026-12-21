export const SUMMARY_EMPTY_MESSAGE = 'Summary appears after the first reply.';
export const SUMMARY_LOADING_MESSAGE = 'Reading this thread…';
export const SUMMARY_ERROR_MESSAGE = 'Could not update this thread summary.';

export function summarySectionView({
  title = '',
  summary = '',
  summaryUpdated = null,
  summaryRegenerating = false,
  hasContext = true,
  error = '',
} = {}) {
  const titleText = typeof title === 'string' ? title.trim() : '';
  const text = typeof summary === 'string' ? summary.trim() : '';
  const updated = Number.isFinite(summaryUpdated) ? summaryUpdated : null;
  const loading = Boolean(summaryRegenerating);
  const status = loading && !text ? 'loading' : text ? 'ready' : error ? 'error' : 'empty';
  const canUpdate = Boolean(hasContext) && !loading;
  const buttonLabel = loading ? 'Updating thread summary' : 'Update thread summary';
  const buttonTitle = loading
    ? 'Updating thread summary…'
    : !hasContext
      ? 'Start a conversation before updating this thread summary'
      : 'Update thread summary';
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
    title: titleText,
    text,
    updated,
    loading,
    canUpdate,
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
