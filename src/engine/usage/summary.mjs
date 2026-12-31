import { priceUsageRecord } from './pricing.mjs';

export const USAGE_PERIODS = Object.freeze([7, 30, 90]);

const DAY_MS = 86_400_000;

export function normalizeUsageDays(value) {
  const days =
    typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return USAGE_PERIODS.includes(days) ? days : 30;
}

function makeDayFormatter(timeZone) {
  let effectiveTimeZone = timeZone;
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: effectiveTimeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    effectiveTimeZone = 'UTC';
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  }
  return {
    timeZone: effectiveTimeZone,
    dayKey: (timestampMs) => formatter.format(new Date(timestampMs)),
  };
}

function dayRange(sinceDay, untilDay) {
  const days = [];
  const start = Date.parse(`${sinceDay}T00:00:00Z`);
  const end = Date.parse(`${untilDay}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return days;
  for (let cursor = start; cursor <= end; cursor += DAY_MS) {
    days.push(new Date(cursor).toISOString().slice(0, 10));
  }
  return days;
}

function tokenCount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function mergeCopy(held, copy) {
  const totals = held.totals;
  const copyTotals = copy.totals;
  return {
    ...held,
    totals: {
      uncachedInputTokens: Math.max(tokenCount(totals.uncachedInputTokens), tokenCount(copyTotals.uncachedInputTokens)),
      cachedInputTokens: Math.max(tokenCount(totals.cachedInputTokens), tokenCount(copyTotals.cachedInputTokens)),
      cacheCreationTokens: Math.max(tokenCount(totals.cacheCreationTokens), tokenCount(copyTotals.cacheCreationTokens)),
      outputTokens: Math.max(tokenCount(totals.outputTokens), tokenCount(copyTotals.outputTokens)),
      reasoningTokens: Math.max(tokenCount(totals.reasoningTokens), tokenCount(copyTotals.reasoningTokens)),
    },
    reportedCostUsd:
      held.reportedCostUsd === null
        ? copy.reportedCostUsd
        : copy.reportedCostUsd === null
          ? held.reportedCostUsd
          : Math.max(held.reportedCostUsd, copy.reportedCostUsd),
  };
}

export function summarizeUsage(
  records = [],
  { days = 30, now = Date.now(), timeZone = 'UTC', rates = new Map() } = {},
) {
  const normalizedDays = normalizeUsageDays(days);
  const nowMs = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  const formatter = makeDayFormatter(timeZone);
  const untilDay = formatter.dayKey(nowMs);
  const sinceDay = new Date(Date.parse(`${untilDay}T00:00:00Z`) - (normalizedDays - 1) * DAY_MS)
    .toISOString()
    .slice(0, 10);

  const deduped = new Map();
  for (const record of Array.isArray(records) ? records : []) {
    if (!record || typeof record !== 'object') continue;
    if (typeof record.timestampMs !== 'number' || !Number.isFinite(record.timestampMs)) continue;
    const day = formatter.dayKey(record.timestampMs);
    if (day < sinceDay || day > untilDay) continue;
    const key = record.dedupeKey === null || record.dedupeKey === undefined ? null : record.dedupeKey;
    if (key === null) {
      deduped.set(Symbol(), record);
      continue;
    }
    const held = deduped.get(key);
    deduped.set(key, held === undefined ? record : mergeCopy(held, record));
  }

  const totals = {
    uncachedInputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
  };
  let totalTokens = 0;
  let costUsd = 0;
  let count = 0;
  let unpricedRecords = 0;
  let unpricedTokens = 0;
  let providerReportedRecords = 0;
  let cacheSavingsUsd = 0;
  let cacheSavingsUnknown = false;
  const sessions = new Set();
  const models = new Map();
  const providers = new Map();
  const daily = new Map(dayRange(sinceDay, untilDay).map((day) => [day, { day, totalTokens: 0, costUsd: 0 }]));

  for (const record of deduped.values()) {
    const recordTotals = {
      uncachedInputTokens: tokenCount(record.totals?.uncachedInputTokens),
      cachedInputTokens: tokenCount(record.totals?.cachedInputTokens),
      cacheCreationTokens: tokenCount(record.totals?.cacheCreationTokens),
      outputTokens: tokenCount(record.totals?.outputTokens),
      reasoningTokens: tokenCount(record.totals?.reasoningTokens),
    };
    const recordTotal =
      recordTotals.uncachedInputTokens +
      recordTotals.cachedInputTokens +
      recordTotals.cacheCreationTokens +
      recordTotals.outputTokens;
    const priced = priceUsageRecord(rates, record);
    const cost = typeof priced.costUsd === 'number' && Number.isFinite(priced.costUsd) ? priced.costUsd : 0;

    count += 1;
    totalTokens += recordTotal;
    costUsd += cost;
    for (const channel of Object.keys(totals)) totals[channel] += recordTotals[channel];
    const provider = record.provider || 'opencode';
    let providerTotals = providers.get(provider);
    if (providerTotals === undefined) {
      providerTotals = { provider, totalTokens: 0, costUsd: 0, records: 0, unpricedRecords: 0 };
      providers.set(provider, providerTotals);
    }
    providerTotals.totalTokens += recordTotal;
    providerTotals.costUsd += cost;
    providerTotals.records += 1;
    if (priced.costSource === 'unpriced') providerTotals.unpricedRecords += 1;
    if (typeof record.sessionId === 'string' && record.sessionId)
      sessions.add(JSON.stringify([provider, record.sessionId]));
    if (priced.costSource === 'unpriced') {
      unpricedRecords += 1;
      unpricedTokens += recordTotal;
    }
    if (priced.costSource === 'providerReported') providerReportedRecords += 1;
    if (recordTotals.cachedInputTokens > 0 && priced.cacheSavingsUsd === null) {
      cacheSavingsUnknown = true;
    } else {
      cacheSavingsUsd += priced.cacheSavingsUsd ?? 0;
    }

    const modelName = typeof record.model === 'string' ? record.model : String(record.model ?? '');
    const modelKey = JSON.stringify([provider, modelName]);
    let model = models.get(modelKey);
    if (model === undefined) {
      model = {
        model: modelName,
        provider,
        totalTokens: 0,
        costUsd: 0,
        tokens: { ...recordTotals },
        records: 0,
        unpricedRecords: 0,
        unpricedTokens: 0,
      };
      models.set(modelKey, model);
    }
    model.totalTokens += recordTotal;
    model.costUsd += cost;
    model.records += 1;
    for (const channel of Object.keys(model.tokens)) model.tokens[channel] += recordTotals[channel];
    if (priced.costSource === 'unpriced') {
      model.unpricedRecords += 1;
      model.unpricedTokens += recordTotal;
    }

    const day = formatter.dayKey(record.timestampMs);
    const bucket = daily.get(day);
    if (bucket !== undefined) {
      bucket.totalTokens += recordTotal;
      bucket.costUsd += cost;
    }
  }

  const modelRows = [...models.values()]
    .map((model) => ({
      ...model,
      costUnknown: model.records > 0 && model.unpricedRecords === model.records,
      tokenShare: totalTokens > 0 ? model.totalTokens / totalTokens : 0,
      costShare: costUsd > 0 ? model.costUsd / costUsd : 0,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens || b.costUsd - a.costUsd || a.model.localeCompare(b.model));

  return {
    days: normalizedDays,
    readAt: nowMs,
    timeZone: formatter.timeZone,
    sinceDay,
    untilDay,
    totals: { ...totals, totalTokens },
    costUsd,
    records: count,
    sessions: sessions.size,
    unpricedTokens,
    unpricedRecords,
    providerReportedRecords,
    cacheSavingsUsd: cacheSavingsUnknown ? null : cacheSavingsUsd,
    providers: [...providers.values()].sort(
      (a, b) => b.totalTokens - a.totalTokens || a.provider.localeCompare(b.provider),
    ),
    models: modelRows,
    daily: [...daily.values()],
  };
}
