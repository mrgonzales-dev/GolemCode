import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function object(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {};
}

function tokens(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
}

function text(value) {
  return typeof value === 'string' ? value : '';
}

const isNotFound = (error) => error?.code === 'ENOENT';

const LITELLM_PREFIXES = new Map([['opencode-go', 'opencode_go']]);
const OPENCODE_GATEWAYS = new Set(['opencode', 'opencode-go']);
const FREE_GATEWAY_MODELS = new Set(['opencode/big-pickle', 'opencode-go/beam-contributor']);
const NVIDIA_MAKER_PREFIXES = new Map([
  ['minimaxai', 'minimax'],
  ['moonshotai', 'moonshot'],
  ['z-ai', 'zai'],
]);

const OPENCODE_DB_NAME_PATTERN = /^opencode(?:-[a-zA-Z0-9_-]+)?\.db$/;
const MESSAGE_PAGE_SIZE = 64;

function nvidiaRateModel(model) {
  const slash = model.indexOf('/');
  const maker = NVIDIA_MAKER_PREFIXES.get(model.slice(0, slash));
  return slash === -1 || maker === undefined ? undefined : `${maker}${model.slice(slash)}`;
}

function totalTokens(totals) {
  return (
    totals.uncachedInputTokens +
    totals.cachedInputTokens +
    totals.cacheCreationTokens +
    totals.outputTokens
  );
}

export function parseOpenCodeMessage(source, fallback = {}) {
  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch {
    return null;
  }
  const message = object(parsed);
  if (message.role !== undefined && message.role !== 'assistant') return null;
  const usage = object(message.tokens);
  const cache = object(usage.cache);
  const modelReference = object(message.model);
  const model = text(modelReference.id) || text(modelReference.modelID) || text(message.modelID);
  const providerId = text(modelReference.providerID) || text(message.providerID);
  const timestampMs = object(message.time).created ?? fallback.timestampMs;
  if (!model || typeof timestampMs !== 'number' || !Number.isFinite(timestampMs)) return null;
  const reasoningTokens = tokens(usage.reasoning);
  const totals = {
    uncachedInputTokens: tokens(usage.input),
    cachedInputTokens: tokens(cache.read),
    cacheCreationTokens: tokens(cache.write),
    outputTokens: tokens(usage.output) + reasoningTokens,
    reasoningTokens,
  };
  const id = fallback.id || text(message.id);
  const cost = message.cost;
  const paid = typeof cost === 'number' && Number.isFinite(cost) && cost > 0;
  if (totalTokens(totals) === 0 && !paid) return null;
  const prefix = LITELLM_PREFIXES.get(providerId);
  const rateModel =
    prefix !== undefined && !model.includes('/')
      ? `${prefix}/${model}`
      : providerId === 'nvidia'
        ? nvidiaRateModel(model)
        : undefined;
  const free =
    OPENCODE_GATEWAYS.has(providerId) &&
    (model.endsWith('-free') || FREE_GATEWAY_MODELS.has(`${providerId}/${model}`));
  return {
    provider: 'opencode',
    timestampMs,
    model,
    ...(rateModel ? { rateModel } : {}),
    sessionId: fallback.sessionId || text(message.sessionID),
    totals,
    reportedCostUsd: paid || (free && cost === 0) ? cost : null,
    dedupeKey: id ? `opencode:${id}` : null,
  };
}

export function resolveOpenCodeDataDirs(environment = process.env, home = homedir()) {
  const roots = environment.OPENCODE_DATA_DIR?.split(',').map((value) => value.trim()).filter(Boolean);
  const dataHome = environment.XDG_DATA_HOME?.trim();
  const fallbackBase =
    dataHome && isAbsolute(dataHome) ? dataHome : join(home, '.local', 'share');
  const candidates = roots?.length ? roots : [join(fallbackBase, 'opencode')];
  const canonical = [];
  const seen = new Set();
  for (const value of candidates) {
    const expanded =
      value === '~'
        ? home
        : value.startsWith('~/') || value.startsWith('~\\')
          ? join(home, value.slice(2))
          : value;
    let resolved = resolve(expanded);
    try {
      if (existsSync(resolved)) resolved = realpathSync(resolved);
    } catch {
      /* Keep the resolved path when the target does not exist or cannot be canonicalized. */
    }
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    canonical.push(resolved);
  }
  return canonical;
}

function columnsOf(db, table) {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name));
}

function scanDatabase(dbPath, file, sinceMs, append, markError) {
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 100');
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => row.name),
    );
    if (!tables.has('message') && !tables.has('session_message')) {
      markError();
      return;
    }

    const forks = new Map();
    if (
      tables.has('session_v2') &&
      tables.has('session_message') &&
      columnsOf(db, 'session_message').has('seq') &&
      columnsOf(db, 'session_v2').has('fork_boundary')
    ) {
      const resolved = db
        .prepare(
          `SELECT fork.id, fork.fork_session_id AS parent, fork.time_created AS created,
             (SELECT MAX(copied.seq) FROM session_message AS copied
              WHERE copied.session_id = fork.fork_session_id
                AND CASE json_extract(fork.fork_boundary, '$.type')
                  WHEN 'through' THEN copied.seq <= boundary.seq
                  WHEN 'before' THEN copied.seq < boundary.seq
                END) AS last_copied_seq
           FROM session_v2 AS fork
           JOIN session_message AS boundary
             ON boundary.session_id = fork.fork_session_id
            AND boundary.id = json_extract(fork.fork_boundary, '$.messageID')
           WHERE fork.fork_session_id IS NOT NULL AND json_valid(fork.fork_boundary)`,
        )
        .all();
      for (const row of resolved) {
        if (typeof row.last_copied_seq !== 'number' || typeof row.created !== 'number') continue;
        forks.set(text(row.id), {
          parent: text(row.parent),
          lastCopiedSeq: row.last_copied_seq,
          created: row.created,
        });
      }
    }

    const original = (sessionId, seq, created) => {
      const visited = new Set();
      let session = sessionId;
      for (
        let fork = forks.get(session);
        fork !== undefined &&
        seq <= fork.lastCopiedSeq &&
        created < fork.created &&
        !visited.has(session);
        fork = forks.get(session)
      ) {
        visited.add(session);
        session = fork.parent;
      }
      return `${session}:${seq}`;
    };
    const originals = new Set();

    for (const table of ['message', 'session_message']) {
      if (!tables.has(table)) continue;
      const columns = columnsOf(db, table);
      const timestamp = columns.has('time_created') ? 'time_created' : 'NULL';
      const updated = columns.has('time_updated') ? 'time_updated' : 'NULL';
      const lineage =
        table === 'session_message' && forks.size > 0 && columns.has('seq') ? 'seq' : 'NULL';
      const predicates = table === 'session_message' ? ["type IN ('assistant', 'compaction')"] : [];
      if (timestamp !== 'NULL') predicates.push('time_created >= ?');
      const listed = db
        .prepare(
          `SELECT rowid AS row_id, id, ${updated} AS updated, octet_length(data) AS size,
             ${timestamp} AS created, ${lineage} AS seq
           FROM ${table}
           ${predicates.length ? `WHERE ${predicates.join(' AND ')}` : ''}`,
        )
        .all(...(timestamp === 'NULL' ? [] : [sinceMs]))
        .sort((a, b) => a.row_id - b.row_id);
      const validAssistant = `CASE WHEN typeof(data) = 'text' AND json_valid(data)
        THEN json_type(data, '$.role') IS NULL OR data ->> '$.role' = 'assistant' END`;
      for (let start = 0; start < listed.length; start += MESSAGE_PAGE_SIZE) {
        const page = listed.slice(start, start + MESSAGE_PAGE_SIZE);
        const rows = db
          .prepare(
            `SELECT rowid AS row_id, id, session_id, ${timestamp} AS created, json_object(
               'tokens', data -> '$.tokens', 'cost', data -> '$.cost',
               'model', data -> '$.model', 'modelID', data -> '$.modelID',
               'providerID', data -> '$.providerID',
               'time', data -> '$.time', 'id', data -> '$.id', 'sessionID', data -> '$.sessionID'
             ) AS data
             FROM ${table}
             WHERE rowid IN (${page.map(() => '?').join(', ')}) AND ${validAssistant}
             ORDER BY rowid`,
          )
          .all(...page.map((row) => row.row_id));
        const parsed = new Map();
        for (const row of rows) {
          parsed.set(
            row.row_id,
            parseOpenCodeMessage(text(row.data), {
              id: text(row.id),
              sessionId: text(row.session_id),
              ...(typeof row.created === 'number' ? { timestampMs: row.created } : {}),
            }),
          );
        }
        for (const row of page) {
          const record = parsed.get(row.row_id) ?? null;
          if (record !== null && typeof row.seq === 'number') {
            const copyOf = original(record.sessionId, row.seq, record.timestampMs);
            if (originals.has(copyOf)) continue;
            originals.add(copyOf);
          }
          append(file.records, record);
        }
      }
    }
  } catch {
    markError();
  } finally {
    try {
      db?.close();
    } catch {
      /* Ignore close failures on a corrupt database. */
    }
  }
}

export function readOpenCodeUsage(roots, sinceMs) {
  if (!Array.isArray(roots)) throw new TypeError('OpenCode usage roots must be an array.');
  const files = [];
  const seen = new Set();
  let found = false;
  let error = false;
  const markError = () => {
    error = true;
  };
  const append = (records, record) => {
    if (record === null || record.timestampMs < sinceMs) return;
    if (record.dedupeKey !== null) {
      if (seen.has(record.dedupeKey)) return;
      seen.add(record.dedupeKey);
    }
    records.push(record);
  };

  for (const root of roots) {
    let names = [];
    try {
      names = readdirSync(root);
    } catch (caught) {
      if (!isNotFound(caught)) error = true;
    }
    const databases = names
      .filter((name) => OPENCODE_DB_NAME_PATTERN.test(name))
      .filter((name) => {
        try {
          return lstatSync(join(root, name)).isFile();
        } catch (caught) {
          if (!isNotFound(caught)) error = true;
          return false;
        }
      })
      .sort((a, b) => (a === 'opencode.db' ? -1 : b === 'opencode.db' ? 1 : a.localeCompare(b)));
    for (const name of databases) {
      found = true;
      const file = { path: join(root, name), records: [] };
      files.push(file);
      scanDatabase(file.path, file, sinceMs, append, markError);
    }

    const directories = [join(root, 'storage', 'message')];
    while (directories.length > 0) {
      const directory = directories.pop();
      let entries;
      try {
        entries = readdirSync(directory, { withFileTypes: true });
      } catch (caught) {
        if (!isNotFound(caught)) error = true;
        continue;
      }
      for (const entry of entries) {
        const fullPath = join(directory, entry.name);
        if (entry.isDirectory()) {
          directories.push(fullPath);
          continue;
        }
        let info;
        if (entry.isSymbolicLink()) continue;
        if (!entry.isFile()) {
          try {
            info = lstatSync(fullPath);
          } catch (caught) {
            if (!isNotFound(caught)) error = true;
            continue;
          }
          if (!info.isFile()) continue;
        }
        if (!entry.name.endsWith('.json')) continue;
        const id = entry.name.slice(0, -5);
        let mtimeMs;
        try {
          info ??= lstatSync(fullPath);
          mtimeMs = info.mtimeMs;
        } catch (caught) {
          if (!isNotFound(caught)) error = true;
          continue;
        }
        const skip = seen.has(`opencode:${id}`) || mtimeMs < sinceMs;
        if (found && skip) continue;
        found = true;
        if (skip) continue;
        const file = { path: fullPath, records: [] };
        files.push(file);
        try {
          append(file.records, parseOpenCodeMessage(readFileSync(fullPath, 'utf8'), { id }));
        } catch (caught) {
          if (!isNotFound(caught)) error = true;
        }
      }
    }
  }

  return { files, missing: !found && !error, error };
}
