const SESSION_MINS = 5 * 60;
const WEEK_MINS = 7 * 24 * 60;
const MONTH_MINS = 30 * 24 * 60;

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const clampPercent = (value) => Math.max(0, Math.min(100, value));

function isoFromEpochSeconds(value) {
  const seconds = finiteNumber(value);
  if (seconds === null || seconds <= 0) return undefined;
  const date = new Date(seconds * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

function kindForDuration(mins) {
  if (mins >= MONTH_MINS) return 'monthly';
  if (mins >= WEEK_MINS) return 'weekly';
  return 'session';
}

function labelForKind(kind) {
  return kind === 'session' ? 'Session' : kind === 'weekly' ? 'Weekly' : 'Monthly';
}

export function codexRateLimitsToWindows(snapshot) {
  if (!isObject(snapshot)) return [];
  // Model-specific snapshots must not overwrite the main allowance.
  if (typeof snapshot.limitId === 'string' && snapshot.limitId.length > 0 && snapshot.limitId !== 'codex') {
    return [];
  }
  const monthlyPlan = snapshot.planType === 'free' || snapshot.planType === 'go';
  const positions = [
    ['primary', snapshot.primary, monthlyPlan ? MONTH_MINS : SESSION_MINS],
    ['secondary', snapshot.secondary, WEEK_MINS],
  ];
  const windows = [];
  for (const [id, window, fallbackMins] of positions) {
    if (!isObject(window)) continue;
    const usedPercent = finiteNumber(window.usedPercent);
    if (usedPercent === null) continue;
    const explicit = finiteNumber(window.windowDurationMins);
    const windowDurationMins = explicit !== null && explicit > 0 ? explicit : fallbackMins;
    const kind = kindForDuration(windowDurationMins);
    const resetsAt = isoFromEpochSeconds(window.resetsAt);
    windows.push({
      id,
      kind,
      label: labelForKind(kind),
      usedPercent: clampPercent(usedPercent),
      windowDurationMins,
      ...(resetsAt === undefined ? {} : { resetsAt }),
    });
  }
  const individual = snapshot.individualLimit;
  if (isObject(individual)) {
    const remaining = finiteNumber(individual.remainingPercent);
    if (remaining !== null) {
      const resetsAt = isoFromEpochSeconds(individual.resetsAt);
      windows.push({
        id: 'individual',
        kind: 'monthly',
        label: 'Monthly credit limit',
        usedPercent: clampPercent(100 - remaining),
        ...(resetsAt === undefined ? {} : { resetsAt }),
      });
    }
  }
  return windows;
}

export function codexRateLimitsToResetCredits(summary) {
  if (!isObject(summary)) return undefined;
  const credits = Array.isArray(summary.credits) ? summary.credits : [];
  const expiries = credits
    .filter((credit) => isObject(credit) && credit.status === 'available')
    .map((credit) => finiteNumber(credit.expiresAt))
    .filter((value) => value !== null && value > 0);
  const declared = finiteNumber(summary.availableCount);
  const availableCount =
    declared !== null ? Math.max(0, Math.trunc(declared)) : expiries.length;
  const nextExpiresAt =
    expiries.length > 0 ? new Date(Math.min(...expiries) * 1000).toISOString() : undefined;
  return {
    availableCount,
    ...(nextExpiresAt === undefined ? {} : { nextExpiresAt }),
  };
}

export function codexRateLimitsToLimits({ snapshot, rateLimitsByLimitId, resetCredits, checkedAt } = {}) {
  const windows = codexRateLimitsToWindows(rateLimitsByLimitId?.codex ?? snapshot);
  const credits = codexRateLimitsToResetCredits(resetCredits);
  return {
    checkedAt,
    windows,
    unavailable:
      windows.length > 0
        ? null
        : {
            reason: 'unsupported',
            message: 'Codex did not report any usage windows for this account.',
          },
    ...(credits === undefined ? {} : { resetCredits: credits }),
  };
}
