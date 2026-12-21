import { USAGE_PERIODS, normalizeUsageDays, summarizeUsage } from '../../engine/usage/summary.mjs';
import { loadUsageRates } from './rates.mjs';
import { scanOpenCodeUsageInWorker } from './scan.mjs';

const DAY_MS = 86_400_000;

export class UsageService {
  constructor({
    roots,
    ratesPath,
    now = () => Date.now(),
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    scan = scanOpenCodeUsageInWorker,
    loadRates = () => loadUsageRates({ path: ratesPath, now }),
    cacheTtlMs = 30_000,
  }) {
    this.roots = roots;
    this.ratesPath = ratesPath;
    this.now = now;
    this.timeZone = timeZone;
    this.scan = scan;
    this.loadRates = loadRates;
    this.cacheTtlMs = cacheTtlMs;
    this.cache = null;
    this.pending = null;
  }

  async scanCached() {
    if (this.pending) return this.pending;
    const sinceMs = this.now() - (Math.max(...USAGE_PERIODS) + 1) * DAY_MS;
    this.pending = (async () => {
      try {
        const result = await this.scan({ roots: this.roots, sinceMs });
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
