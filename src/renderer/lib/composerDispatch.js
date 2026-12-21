export const FOLLOW_UP_BEHAVIORS = ['steer', 'queue'];

export function resolveComposerDispatch({ running, canSteer, followUpBehavior = 'steer', alternate = false }) {
  if (!running) return 'send';
  if (!canSteer) return 'queue';
  const primary = followUpBehavior === 'queue' ? 'queue' : 'steer';
  if (!alternate) return primary;
  return primary === 'queue' ? 'steer' : 'queue';
}
