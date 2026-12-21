export const FOLLOW_UP_BEHAVIORS = ['steer', 'queue'];

export function resolveComposerDispatch({
  running,
  canSteer,
  followUpBehavior = 'steer',
  alternate = false,
  spawnMode = false,
}) {
  if (spawnMode) return 'spawn';
  if (!running) return 'send';
  if (!canSteer) return 'queue';
  const primary = followUpBehavior === 'queue' ? 'queue' : 'steer';
  if (!alternate) return primary;
  return primary === 'queue' ? 'steer' : 'queue';
}

export function composerSubmitRoute({
  questionActive = false,
  editingQueued = false,
  inlineCommand = null,
  spawnMode = false,
} = {}) {
  if (questionActive) return 'question';
  if (editingQueued) return 'queued-edit';
  if (inlineCommand) return 'command';
  if (spawnMode) return 'spawn';
  return 'message';
}
