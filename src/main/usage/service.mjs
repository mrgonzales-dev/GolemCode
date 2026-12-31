import { readOpenCodeGoUsageLimits } from '../../engine/providers/opencode/limits.mjs';
import { USAGE_PERIODS, normalizeUsageDays, summarizeUsage } from '../../engine/usage/summary.mjs';
import { loadUsageRates } from './rates.mjs';
import { scanUsageInWorker } from './scan.mjs';

const DAY_MS = 86_400_000;

export class UsageService {
  constructor({
    roots,
    codexRoots = [],
    ratesPath,
    now = () => Date.now(),
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    scan = scanUsageInWorker,
    loadRates = () => loadUsageRates({ path: ratesPath, now }),
    readLimits = () => readOpenCodeGoUsageLimits({ env: process.env }),
    readCodexLimits = null,
    cacheTtlMs = 30_000,
  }) {
    this.roots = roots;
    this.codexRoots = codexRoots;
    this.ratesPath = ratesPath;
    this.now = now;
    this.timeZone = timeZone;
    this.scan = scan;
    this.loadRates = loadRates;
    this.readLimits = readLimits;
    this.readCodexLimits = readCodexLimits;
    this.cacheTtlMs = cacheTtlMs;
    this.cache = null;
    this.pending = null;
    this.limitsCache = null;
    this.limitsPending = null;
  }

  async limitSection(id, displayName, read, failureMessage, missingMessage = null) {
    const fallback = (reason, message) => ({
      id,
      displayName,
      checkedAt: new Date(this.now()).toISOString(),
      windows: [],
      unavailable: { reason, message },
    });
    if (typeof read !== 'function') {
      return fallback('unsupported', missingMessage ?? failureMessage);
    }
    let result;
    try {
      result = await read();
    } catch {
      return fallback('probeFailed', failureMessage);
    }
    if (typeof result !== 'object' || result === null || Array.isArray(result)) {
      return missingMessage === null
        ? fallback('probeFailed', failureMessage)
        : fallback('unsupported', missingMessage);
    }
    return { id, displayName, ...result };
  }

  async limits(input = {}) {
    const refresh = input?.refresh === true;
    const fresh = this.limitsCache !== null && this.now() - this.limitsCache.cachedAt < this.cacheTtlMs;
    if (!refresh && fresh) return this.limitsCache.result;
    if (this.limitsPending) return this.limitsPending;
    this.limitsPending = (async () => {
      try {
        const providers = await Promise.all([
          this.limitSection('opencode', 'OpenCode Go', this.readLimits, 'Could not read OpenCode Go limits.'),
          this.limitSection(
            'codex',
            'Codex',
            this.readCodexLimits,
            'Could not read Codex limits.',
            'Codex limits are not connected.',
          ),
        ]);
        const result = { providers };
        this.limitsCache = { cachedAt: this.now(), result };
        return result;
      } finally {
        this.limitsPending = null;
      }
    })();
    return this.limitsPending;
  }

  async scanCached() {
    if (this.pending) return this.pending;
    const sinceMs = this.now() - (Math.max(...USAGE_PERIODS) + 1) * DAY_MS;
    this.pending = (async () => {
      try {
        const result = await this.scan({ roots: this.roots, codexRoots: this.codexRoots, sinceMs });
        this.cache = { scannedAt: this.now(), result };
        return result;
      } finally {
        this.pending = null;
      }
    })();
    return this.pending;
  }

  async summary(input = {}) {
    const days = normalizeUsageDays(input?.days);
    const refresh = input?.refresh === true;
    const fresh = this.cache !== null && this.now() - this.cache.scannedAt < this.cacheTtlMs;
    const result = !refresh && fresh ? this.cache.result : await this.scanCached();
    let rates;
    try {
      rates = await this.loadRates();
    } catch {
      rates = { table: new Map(), source: 'unavailable', fetchedAt: null };
    }
    const records = (result?.files ?? []).flatMap((file) => file.records ?? []);
    const summary = summarizeUsage(records, {
      days,
      now: this.now(),
      timeZone: this.timeZone,
      rates: rates?.table ?? new Map(),
    });
    return {
      ...summary,
      missing: Boolean(result?.missing),
      error: Boolean(result?.error),
      ratesSource: rates?.source ?? 'unavailable',
      ratesFetchedAt: rates?.fetchedAt ?? null,
    };
  }
}
