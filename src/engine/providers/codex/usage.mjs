import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const USAGE_FIELDS = [
  'input_tokens',
  'cached_input_tokens',
  'cache_write_input_tokens',
  'output_tokens',
  'reasoning_output_tokens',
  'total_tokens',
];

const USAGE_MARKERS = ['"token_count"', '"token_usage_record"', '"turn_context"', '"session_meta"'];

const FORK_COPY_MAX_GAP_MS = 1000;

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseTimestampMs(value) {
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function readCount(value, fallback) {
  if (value === undefined) return fallback;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null;
}

function readCodexTokenUsage(value) {
  if (!isObject(value)) return null;
  const input = readCount(value.input_tokens, null);
  const output = readCount(value.output_tokens, null);
  if (input === null || output === null) return null;
  const cached = readCount(value.cached_input_tokens, 0);
  const cacheWrite = readCount(value.cache_write_input_tokens, 0);
  const reasoning = readCount(value.reasoning_output_tokens, 0);
  const total = readCount(value.total_tokens, input + output);
  if (cached === null || cacheWrite === null || reasoning === null || total === null) return null;
  if (cached + cacheWrite > input || reasoning > output || total < input + output) return null;
  return {
    input_tokens: input,
    cached_input_tokens: cached,
    cache_write_input_tokens: cacheWrite,
    output_tokens: output,
    reasoning_output_tokens: reasoning,
    total_tokens: total,
  };
}

function usageFromFields(values) {
  return readCodexTokenUsage(Object.fromEntries(USAGE_FIELDS.map((key) => [key, values[key]])));
}

function advanceCodexUsage(previous, last) {
  return usageFromFields(Object.fromEntries(USAGE_FIELDS.map((key) => [key, (previous?.[key] ?? 0) + last[key]])));
}

function equalCodexUsage(a, b) {
  return USAGE_FIELDS.every((key) => a[key] === b[key]);
}

// Every move of the baseline dates it, so an older snapshot re-emitted later is never a rewind.
function dateCodexBaseline(state, timestampMs) {
  state.latestCumulativeAtMs = Math.max(state.latestCumulativeAtMs ?? timestampMs, timestampMs);
}

// A zeroed baseline rebases the counters, so the sequence start measured against it is forgotten.
function rebaseCodexUsage(state, cumulative, timestampMs) {
  state.lastCumulativeUsage = cumulative;
  dateCodexBaseline(state, timestampMs);
  state.pendingRequests = undefined;
  if (cumulative.input_tokens + cumulative.output_tokens === 0) state.sequenceStartSignature = undefined;
}

function isForkedSessionMeta(payload) {
  if (typeof payload.forked_from_id === 'string') return true;
  const subagent = isObject(payload.source) ? payload.source.subagent : undefined;
  if (!isObject(subagent)) return false;
  const spawn = subagent.thread_spawn;
  return isObject(spawn) && typeof spawn.parent_thread_id === 'string';
}

// Forks copy and restamp parent history in a burst; genuine child usage follows later.
function isForkCopy(state, timestampMs) {
  if (!state.suppressingForkCopies) return false;
  if (timestampMs - state.forkCopyAnchorMs < FORK_COPY_MAX_GAP_MS) {
    state.forkCopyAnchorMs = timestampMs;
    return true;
  }
  state.suppressingForkCopies = false;
  state.lastUsageSignature = null;
  return false;
}

// An interrupted turn can end before a snapshot reports its last request. Bill those requests only
// when the anonymous ledger entries since the previous snapshot explain the whole gap; `last` is
// the final one, so it overlaps the last queued request.
function unreportedRequests(previous, cumulative, last, pending) {
  if (
    previous === null ||
    pending === undefined ||
    USAGE_FIELDS.some(
      (key) => cumulative[key] - previous[key] !== pending.reduce((sum, request) => sum + request.usage[key], 0),
    )
  ) {
    return null;
  }
  const final = pending.at(-1);
  if (final === undefined) return null;
  const remainder = usageFromFields(Object.fromEntries(USAGE_FIELDS.map((key) => [key, final.usage[key] - last[key]])));
  if (remainder === null) return null;
  return [...pending.slice(0, -1), { ...final, usage: remainder }].filter(
    (request) => request.usage.input_tokens + request.usage.output_tokens > 0,
  );
}

function codexRequestRecord(state, usage, { timestampMs, model }, dedupeKey = null) {
  return {
    provider: 'codex',
    timestampMs,
    model,
    sessionId: state.sessionId,
    totals: {
      // Codex reports `input_tokens` inclusive of the cached portion.
      uncachedInputTokens: usage.input_tokens - usage.cached_input_tokens - usage.cache_write_input_tokens,
      cachedInputTokens: usage.cached_input_tokens,
      cacheCreationTokens: usage.cache_write_input_tokens,
      // Codex output already includes reasoning; it is surfaced separately, not added again.
      outputTokens: usage.output_tokens,
      reasoningTokens: usage.reasoning_output_tokens,
    },
    reportedCostUsd: null,
    dedupeKey,
  };
}

export function initialCodexScanState() {
  return {
    model: '',
    sessionId: '',
    sawSessionMeta: false,
    lastCumulativeUsage: null,
    lastUsageSignature: null,
    sequenceStartSignature: undefined,
    latestCumulativeAtMs: undefined,
    pendingRequests: undefined,
    ledgerActive: false,
    suppressingForkCopies: false,
    forkCopyAnchorMs: 0,
  };
}

/**
 * Identified request-ledger entries report spending independently of context snapshots.
 * Legacy snapshots validate request deltas against cumulative counters.
 */
function parseCodexRecord(parsed, state) {
  if (!isObject(parsed)) return [];
  const payload = parsed.payload;
  if (!isObject(payload)) return [];

  if (parsed.type === 'session_meta') {
    // Only the first meta identifies this session; copied ancestor metas would misattribute later records.
    if (state.sawSessionMeta) return [];
    state.sawSessionMeta = true;
    const id = payload.id ?? payload.session_id;
    if (typeof id === 'string') state.sessionId = id;
    const metaTimestampMs = parseTimestampMs(parsed.timestamp);
    if (metaTimestampMs !== null && isForkedSessionMeta(payload)) {
      state.suppressingForkCopies = true;
      state.forkCopyAnchorMs = metaTimestampMs;
    }
    return [];
  }

  if (parsed.type === 'turn_context') {
    state.ledgerActive = false;
    if (typeof payload.model === 'string' && payload.model.length > 0) state.model = payload.model;
    return [];
  }

  // Request ledgers include spending that context snapshots can omit.
  if (parsed.type === 'token_usage_record') {
    const timestampMs = parseTimestampMs(parsed.timestamp);
    const usage = readCodexTokenUsage(payload.usage);
    if (timestampMs === null || usage === null || state.model.length === 0) return [];
    // Copied history is already billed in the parent.
    if (isForkCopy(state, timestampMs)) return [];
    const responseId = payload.response_id;
    if (typeof responseId === 'string' && responseId.length > 0) {
      const pending = state.pendingRequests ?? [];
      state.ledgerActive = true;
      for (const request of pending) {
        state.lastCumulativeUsage = advanceCodexUsage(state.lastCumulativeUsage, request.usage);
      }
      state.lastCumulativeUsage = advanceCodexUsage(state.lastCumulativeUsage, usage);
      dateCodexBaseline(state, timestampMs);
      state.pendingRequests = undefined;
      return [
        ...pending.map((request) => codexRequestRecord(state, request.usage, request)),
        codexRequestRecord(state, usage, { timestampMs, model: state.model }, `codex:${state.sessionId}:${responseId}`),
      ];
    }
    state.ledgerActive = false;
    (state.pendingRequests ??= []).push({ timestampMs, model: state.model, usage });
    return [];
  }

  if (payload.type !== 'token_count') return [];

  const info = payload.info;
  if (!isObject(info)) return [];

  // Codex may re-emit these counters after the model or timestamp becomes available.
  const timestampMs = parseTimestampMs(parsed.timestamp);
  if (timestampMs === null || state.model.length === 0) return [];

  const last = readCodexTokenUsage(info.last_token_usage);
  const rawCumulative = info.total_token_usage;
  const hasCumulative = rawCumulative !== undefined && rawCumulative !== null;
  const cumulative = hasCumulative ? readCodexTokenUsage(rawCumulative) : null;

  if (isForkCopy(state, timestampMs)) {
    // Copied history is already billed in the parent, but establishes the child's baseline.
    const signature = last === null ? null : JSON.stringify(last);
    if (cumulative !== null) rebaseCodexUsage(state, cumulative, timestampMs);
    else if (!hasCumulative && last !== null && signature !== state.lastUsageSignature) {
      state.lastCumulativeUsage = advanceCodexUsage(state.lastCumulativeUsage, last);
      dateCodexBaseline(state, timestampMs);
    }
    state.lastUsageSignature = signature;
    return [];
  }

  // Context snapshots can rewind on resume and omit compaction spending; identified requests are authoritative.
  if (state.ledgerActive) {
    if (cumulative !== null) rebaseCodexUsage(state, cumulative, timestampMs);
    return [];
  }

  const previous = state.lastCumulativeUsage;
  const latestCumulativeAtMs = state.latestCumulativeAtMs;
  const pending = state.pendingRequests;
  // A valid snapshot remains the next baseline even when its paired request is malformed.
  if (cumulative !== null) rebaseCodexUsage(state, cumulative, timestampMs);
  if (last === null || (hasCumulative && cumulative === null)) return [];

  // Zero-component counters report context size, not a request: fill_to_context_window, or the
  // post-compaction marker whose total is the new context size (its cumulative may reset to zero).
  if (last.input_tokens + last.output_tokens === 0) {
    state.lastUsageSignature = null;
    return [];
  }

  if (cumulative !== null && previous !== null && equalCodexUsage(cumulative, previous)) return [];

  if (last.total_tokens !== last.input_tokens + last.output_tokens) return [];

  const signature = JSON.stringify(last);
  let bridged = [];
  if (cumulative !== null) {
    // A session resumed in a new Codex process restarts its cumulative counters at this request.
    const restarted = equalCodexUsage(cumulative, last);
    const sequenceStart = JSON.stringify([timestampMs, last]);
    // Only the same event is a replay; a later request can restart with identical counters.
    if (restarted && sequenceStart === state.sequenceStartSignature) {
      state.lastCumulativeUsage = previous;
      // The retained baseline keeps its own age; one of unknown age must not take the replay's.
      if (latestCumulativeAtMs === undefined) state.latestCumulativeAtMs = undefined;
      return [];
    }
    // Forks and paginated continuations can inherit totals without copying a counter snapshot, and
    // a later request can continue from an earlier snapshot; a re-emitted old snapshot is not later.
    // Only bill the latest request, and require the unseen prefix to be valid usage too. A baseline
    // of unknown age cannot order the snapshot.
    const lowered = previous !== null && USAGE_FIELDS.some((key) => cumulative[key] < previous[key]);
    const rewound = lowered && latestCumulativeAtMs !== undefined && timestampMs > latestCumulativeAtMs;
    const reconciled =
      previous === null || rewound
        ? usageFromFields(Object.fromEntries(USAGE_FIELDS.map((key) => [key, cumulative[key] - last[key]]))) !== null
        : USAGE_FIELDS.every((key) => cumulative[key] - previous[key] === last[key]);
    if (!restarted && !reconciled) {
      const requests = unreportedRequests(previous, cumulative, last, pending);
      if (requests === null) {
        // A rejected snapshot from before the baseline's time is a replay, not the next baseline.
        // At the baseline's own time only lower counters are one; zeroed counters still rebase.
        const replayed =
          latestCumulativeAtMs !== undefined &&
          (timestampMs < latestCumulativeAtMs ||
            (timestampMs === latestCumulativeAtMs &&
              lowered &&
              cumulative.input_tokens + cumulative.output_tokens > 0));
        if (replayed) {
          state.lastCumulativeUsage = previous;
          if (pending !== undefined) state.pendingRequests = pending;
        }
        return [];
      }
      bridged = requests;
    }
    if (restarted) state.sequenceStartSignature = sequenceStart;
  } else {
    if (signature === state.lastUsageSignature) return [];
    // Advance expected totals for billed legacy requests so a cumulative re-emission is stale.
    const advanced = advanceCodexUsage(previous, last);
    if (advanced === null) return [];
    state.lastCumulativeUsage = advanced;
    dateCodexBaseline(state, timestampMs);
  }
  state.lastUsageSignature = signature;

  return [
    ...bridged.map((request) => codexRequestRecord(state, request.usage, request)),
    codexRequestRecord(state, last, { timestampMs, model: state.model }),
  ];
}

export function parseCodexLine(line, state) {
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [];
  }
  return parseCodexRecord(parsed, state);
}

export function resolveCodexUsageDirs(environment = process.env, home = homedir()) {
  const configured = typeof environment?.CODEX_HOME === 'string' ? environment.CODEX_HOME.trim() : '';
  let codexHome;
  if (configured) {
    const expanded =
      configured === '~'
        ? home
        : configured.startsWith('~/') || configured.startsWith('~\\')
          ? join(home, configured.slice(2))
          : configured;
    codexHome = resolve(expanded);
  } else {
    codexHome = join(home, '.codex');
  }
  return [join(codexHome, 'sessions'), join(codexHome, 'archived_sessions')];
}

const isNotFound = (error) => error?.code === 'ENOENT';

export function readCodexUsage(directories, sinceMs) {
  if (!Array.isArray(directories)) throw new TypeError('Codex usage directories must be an array.');
  const files = [];
  const seen = new Set();
  let found = false;
  let error = false;
  const append = (records, record) => {
    if (record.timestampMs < sinceMs) return;
    if (record.dedupeKey !== null) {
      if (seen.has(record.dedupeKey)) return;
      seen.add(record.dedupeKey);
    }
    records.push(record);
  };

  for (const directory of directories) {
    const candidates = [];
    const pendingDirs = [directory];
    while (pendingDirs.length > 0) {
      const current = pendingDirs.pop();
      let entries;
      try {
        entries = readdirSync(current, { withFileTypes: true });
      } catch (caught) {
        if (!isNotFound(caught)) error = true;
        continue;
      }
      for (const entry of entries) {
        const fullPath = join(current, entry.name);
        if (entry.isDirectory()) {
          pendingDirs.push(fullPath);
          continue;
        }
        if (entry.isSymbolicLink()) continue;
        if (!entry.name.endsWith('.jsonl')) continue;
        let info;
        try {
          info = lstatSync(fullPath);
        } catch (caught) {
          if (!isNotFound(caught)) error = true;
          continue;
        }
        if (!info.isFile()) continue;
        candidates.push({ path: fullPath, mtimeMs: info.mtimeMs });
      }
    }
    candidates.sort((a, b) => a.path.localeCompare(b.path));
    for (const candidate of candidates) {
      found = true;
      if (candidate.mtimeMs < sinceMs) continue;
      const file = { path: candidate.path, records: [] };
      files.push(file);
      let contents;
      try {
        contents = readFileSync(candidate.path, 'utf8');
      } catch (caught) {
        if (!isNotFound(caught)) error = true;
        continue;
      }
      const state = initialCodexScanState();
      for (const line of contents.split('\n')) {
        if (!USAGE_MARKERS.some((marker) => line.includes(marker))) continue;
        for (const record of parseCodexLine(line, state)) append(file.records, record);
      }
    }
  }

  return { files, missing: !found && !error, error };
}
