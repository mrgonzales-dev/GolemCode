import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseRateTable } from '../../engine/usage/pricing.mjs';

export const USAGE_RATES_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
export const RATES_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_VERSION = 1;

export async function defaultFetchDocument() {
  const response = await fetch(USAGE_RATES_URL, {
    signal: AbortSignal.timeout(10_000),
    redirect: 'error',
    headers: { accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`Usage rates request failed (HTTP ${response.status}).`);
  const document = await response.json();
  if (typeof document !== 'object' || document === null || Array.isArray(document)) {
    throw new Error('Usage rates response was not an object.');
  }
  return document;
}

function readCached(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (
      parsed?.version !== CACHE_VERSION ||
      typeof parsed.fetchedAt !== 'number' ||
      !Number.isFinite(parsed.fetchedAt) ||
      typeof parsed.document !== 'object' ||
      parsed.document === null ||
      Array.isArray(parsed.document)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeCached(path, document, fetchedAt) {
  try {
    mkdirSync(dirname(path), { recursive: true });
    const temporary = `${path}.tmp-${process.pid}`;
    writeFileSync(temporary, JSON.stringify({ version: CACHE_VERSION, fetchedAt, document }));
    renameSync(temporary, path);
  } catch {
    /* A cache write failure must not block usage reporting. */
  }
}

export async function loadUsageRates({
  path,
  fetchDocument = defaultFetchDocument,
  now = () => Date.now(),
  ttlMs = RATES_TTL_MS,
}) {
  const cached = readCached(path);
  if (cached !== null && now() - cached.fetchedAt < ttlMs) {
    return { table: parseRateTable(cached.document), source: 'cache', fetchedAt: cached.fetchedAt };
  }
  try {
    const document = await fetchDocument();
    const fetchedAt = now();
    const table = parseRateTable(document);
    writeCached(path, document, fetchedAt);
    return { table, source: 'network', fetchedAt };
  } catch {
    if (cached !== null) {
      return { table: parseRateTable(cached.document), source: 'stale', fetchedAt: cached.fetchedAt };
    }
    return { table: new Map(), source: 'unavailable', fetchedAt: null };
  }
}
