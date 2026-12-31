const INTEGER_FORMATTER = new Intl.NumberFormat('en-US');
const CURRENCY_FORMATTER = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const TOKEN_SUFFIXES = ['K', 'M', 'B', 'T'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const percentFormatters = new Map();

function finiteNonNegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

export function formatUsd(value) {
  return CURRENCY_FORMATTER.format(typeof value === 'number' && Number.isFinite(value) ? value : 0);
}

function trimTokens(value) {
  const abs = Math.abs(value);
  const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
  const fixed = value.toFixed(digits);
  return fixed.includes('.') ? fixed.replace(/0+$/, '').replace(/\.$/, '') : fixed;
}

export function formatTokens(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '0';
  if (Math.abs(Math.round(value)) < 1e3) return INTEGER_FORMATTER.format(Math.round(value));
  let scaled = value / 1e3;
  let unit = 0;
  while (Math.abs(Number(trimTokens(scaled))) >= 1e3 && unit < TOKEN_SUFFIXES.length - 1) {
    scaled /= 1e3;
    unit += 1;
  }
  return `${trimTokens(scaled)}${TOKEN_SUFFIXES[unit]}`;
}

function percentFormatter(digits) {
  let formatter = percentFormatters.get(digits);
  if (formatter === undefined) {
    formatter = new Intl.NumberFormat('en-US', {
      style: 'percent',
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    percentFormatters.set(digits, formatter);
  }
  return formatter;
}

export function formatPercent(share, digits = 1) {
  if (typeof share !== 'number' || !Number.isFinite(share)) return '0%';
  const formatter = percentFormatter(digits);
  const format = (percent) => formatter.format(Number(percent.toFixed(digits)) / 100);
  const percent = share * 100;
  const smallest = 10 ** -digits;
  if (percent > 0 && percent < smallest) return `<${format(smallest)}`;
  const largest = 100 - smallest;
  if (percent < 100 && percent > largest) return `>${format(largest)}`;
  return format(percent);
}

export function formatDayShort(day) {
  if (typeof day !== 'string') return String(day);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return day;
  const month = Number(match[2]);
  const dayOfMonth = Number(match[3]);
  if (month < 1 || month > 12 || dayOfMonth < 1 || dayOfMonth > 31) return day;
  return `${MONTHS[month - 1]} ${dayOfMonth}`;
}

export function usageChartPoints(daily, metric, { width = 960, height = 260, top = 8 } = {}) {
  const items = Array.isArray(daily) ? daily : [];
  const field = metric === 'tokens' ? 'totalTokens' : 'costUsd';
  const values = items.map((item) => finiteNonNegative(item?.[field]));
  const max = values.reduce((peak, value) => Math.max(peak, value), 0);
  const count = items.length;
  const points = items.map((item, index) => {
    const value = values[index];
    const x = count <= 1 ? width / 2 : (index / (count - 1)) * width;
    const y = height - (max > 0 ? (value / max) * (height - top) : 0);
    return { day: item.day, value, x, y };
  });
  return { max, points };
}

function monotoneTangents(points) {
  const count = points.length;
  if (count < 2) return [0];
  const slopes = [];
  for (let index = 0; index < count - 1; index += 1) {
    const dx = (points[index + 1]?.x ?? 0) - (points[index]?.x ?? 0);
    const dy = (points[index + 1]?.y ?? 0) - (points[index]?.y ?? 0);
    slopes.push(dx === 0 ? 0 : dy / dx);
  }
  const tangents = Array.from({ length: count }, () => 0);
  tangents[0] = slopes[0] ?? 0;
  tangents[count - 1] = slopes[count - 2] ?? 0;
  for (let index = 1; index < count - 1; index += 1) {
    const previous = slopes[index - 1] ?? 0;
    const next = slopes[index] ?? 0;
    tangents[index] = previous * next <= 0 ? 0 : (previous + next) / 2;
  }
  for (let index = 0; index < count - 1; index += 1) {
    const slope = slopes[index] ?? 0;
    if (slope === 0) {
      tangents[index] = 0;
      tangents[index + 1] = 0;
      continue;
    }
    const a = (tangents[index] ?? 0) / slope;
    const b = (tangents[index + 1] ?? 0) / slope;
    const magnitude = a * a + b * b;
    if (magnitude > 9) {
      const scale = 3 / Math.sqrt(magnitude);
      tangents[index] = scale * a * slope;
      tangents[index + 1] = scale * b * slope;
    }
  }
  return tangents;
}

function smoothCurve(points) {
  if (points.length < 2) return [];
  const tangents = monotoneTangents(points);
  const segments = [];
  for (let index = 0; index < points.length - 1; index += 1) {
    const from = points[index];
    const to = points[index + 1];
    if (from === undefined || to === undefined) continue;
    const dx = to.x - from.x;
    segments.push({
      from,
      c1: { x: from.x + dx / 3, y: from.y + ((tangents[index] ?? 0) * dx) / 3 },
      c2: { x: to.x - dx / 3, y: to.y - ((tangents[index + 1] ?? 0) * dx) / 3 },
      to,
    });
  }
  return segments;
}

function curvePath(segments) {
  const first = segments[0];
  if (first === undefined) return '';
  let path = `M${first.from.x.toFixed(2)},${first.from.y.toFixed(2)}`;
  for (const segment of segments) {
    path += ` C${segment.c1.x.toFixed(2)},${segment.c1.y.toFixed(2)} ${segment.c2.x.toFixed(2)},${segment.c2.y.toFixed(2)} ${segment.to.x.toFixed(2)},${segment.to.y.toFixed(2)}`;
  }
  return path;
}

export function usageChartPath(points, { width = 960, height = 260 } = {}) {
  if (!Array.isArray(points) || points.length < 2) return { line: '', area: '' };
  const line = curvePath(smoothCurve(points));
  if (line === '') return { line: '', area: '' };
  return { line, area: `${line} L${width},${height} L0,${height} Z` };
}

const ink = (percent) => `color-mix(in oklab, var(--primary) ${percent}%, var(--canvas))`;

export function usageShareSegments(totals = {}) {
  const input = finiteNonNegative(totals.uncachedInputTokens);
  const cacheRead = finiteNonNegative(totals.cachedInputTokens);
  const cacheWrite = finiteNonNegative(totals.cacheCreationTokens);
  const output = finiteNonNegative(totals.outputTokens);
  const reasoning = finiteNonNegative(totals.reasoningTokens);
  const thinking = Math.min(output, reasoning);
  const otherOutput = output - thinking;
  return [
    { key: 'input', label: 'Input', value: input, color: ink(60) },
    { key: 'cacheRead', label: 'Cache read', value: cacheRead, color: ink(30) },
    { key: 'cacheWrite', label: 'Cache write', value: cacheWrite, color: ink(72) },
    { key: 'thinking', label: 'Thinking', value: thinking, color: ink(44) },
    {
      key: 'output',
      label: thinking > 0 ? 'Other output' : 'Output',
      value: otherOutput,
      color: ink(100),
    },
  ];
}

export function limitRemainingPercent(window) {
  const used = typeof window?.usedPercent === 'number' && Number.isFinite(window.usedPercent) ? window.usedPercent : 0;
  return Math.round(100 - Math.max(0, Math.min(100, used)));
}

export function limitPaceRemainingPercent(window, now = Date.now()) {
  const resetsAt = typeof window?.resetsAt === 'string' ? Date.parse(window.resetsAt) : NaN;
  const durationMins = window?.windowDurationMins;
  if (
    !Number.isFinite(resetsAt) ||
    typeof durationMins !== 'number' ||
    !Number.isFinite(durationMins) ||
    durationMins <= 0 ||
    !Number.isFinite(now)
  ) {
    return null;
  }
  const length = durationMins * 60_000;
  const elapsed = Math.max(0, Math.min(1, (length - (resetsAt - now)) / length));
  return Math.round((1 - elapsed) * 100);
}

export function formatLimitReset(window, now = Date.now()) {
  const resetsAt = typeof window?.resetsAt === 'string' ? Date.parse(window.resetsAt) : NaN;
  if (!Number.isFinite(resetsAt)) return '';
  if (resetsAt <= now) return 'resets now';
  const remaining = resetsAt - now;
  if (remaining < 60_000) return 'Resets momentarily';
  const days = Math.floor(remaining / 86_400_000);
  const hours = Math.floor((remaining % 86_400_000) / 3_600_000);
  const minutes = Math.floor((remaining % 3_600_000) / 60_000);
  if (days > 0) return `resets in ${days}d ${hours}h`;
  if (hours > 0) return `resets in ${hours}h ${minutes}m`;
  return `resets in ${Math.max(1, minutes)}m`;
}

export function limitSections(payload) {
  if (typeof payload !== 'object' || payload === null || !Array.isArray(payload.providers)) return [];
  const sections = [];
  for (const entry of payload.providers) {
    if (typeof entry !== 'object' || entry === null) continue;
    if (typeof entry.id !== 'string' || entry.id.length === 0) continue;
    if (typeof entry.displayName !== 'string' || entry.displayName.length === 0) continue;
    const section = {
      id: entry.id,
      displayName: entry.displayName,
      checkedAt: typeof entry.checkedAt === 'string' ? entry.checkedAt : null,
      windows: Array.isArray(entry.windows) ? entry.windows : [],
      unavailable:
        typeof entry.unavailable === 'object' && entry.unavailable !== null ? entry.unavailable : null,
    };
    const credits = entry.resetCredits;
    if (
      typeof credits === 'object' &&
      credits !== null &&
      typeof credits.availableCount === 'number' &&
      Number.isFinite(credits.availableCount) &&
      credits.availableCount > 0
    ) {
      section.resetCredits = {
        availableCount: Math.trunc(credits.availableCount),
        ...(typeof credits.nextExpiresAt === 'string' ? { nextExpiresAt: credits.nextExpiresAt } : {}),
      };
    }
    sections.push(section);
  }
  return sections;
}

export function sortUsageModels(models, metric) {
  const list = Array.isArray(models) ? [...models] : [];
  const number = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  const name = (model) => String(model?.model ?? '');
  if (metric === 'cost') {
    return list.sort((left, right) => {
      const leftUnknown = left?.costUnknown === true;
      const rightUnknown = right?.costUnknown === true;
      if (leftUnknown !== rightUnknown) return leftUnknown ? 1 : -1;
      return (
        number(right.costUsd) - number(left.costUsd) ||
        number(right.totalTokens) - number(left.totalTokens) ||
        name(left).localeCompare(name(right))
      );
    });
  }
  return list.sort(
    (left, right) =>
      number(right.totalTokens) - number(left.totalTokens) ||
      number(right.costUsd) - number(left.costUsd) ||
      name(left).localeCompare(name(right)),
  );
}
