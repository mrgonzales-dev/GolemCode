import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { resolveOpenCodeDataDirs } from './usage.mjs';

export const OPENCODE_GO_USAGE_URL = 'https://opencode.ai/zen/go/v1/usage';

const clampPercent = (value) => Math.max(0, Math.min(100, value));

function checkedAtIso(now) {
  return new Date(now()).toISOString();
}

function failed(checkedAt, message) {
  return { checkedAt, windows: [], unavailable: { reason: 'probeFailed', message } };
}

function unsupported(checkedAt) {
  return { checkedAt, windows: [], unavailable: { reason: 'unsupported' } };
}

function readAuth(environment, root) {
  const inline = environment.OPENCODE_AUTH_CONTENT || undefined;
  if (inline !== undefined) {
    try {
      const parsed = JSON.parse(inline);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error();
      return { auth: parsed, inline: true };
    } catch {
      throw new Error('Could not read OpenCode credentials (OPENCODE_AUTH_CONTENT).');
    }
  }
  let contents;
  try {
    contents = readFileSync(resolve(root, 'auth.json'), 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return { auth: {}, inline: false };
    throw new Error('Could not read OpenCode credentials (auth.json).');
  }
  try {
    const parsed = JSON.parse(contents);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error();
    return { auth: parsed, inline: false };
  } catch {
    throw new Error('Could not read OpenCode credentials (auth.json).');
  }
}

function readStoredKey(root, environment, integrationId) {
  const databaseFile = environment.OPENCODE_DB ?? 'opencode.db';
  if (environment.OPENCODE_AUTH_CONTENT || databaseFile === ':memory:') return undefined;
  let db;
  try {
    db = new DatabaseSync(resolve(root, databaseFile), { readOnly: true });
    db.exec('PRAGMA busy_timeout = 100');
    const row = db
      .prepare(
        `SELECT value FROM credential
         WHERE integration_id = ? AND active IS NOT 0
         ORDER BY active DESC, time_created DESC, id DESC LIMIT 1`,
      )
      .get(integrationId);
    if (typeof row?.value !== 'string') return undefined;
    let stored;
    try {
      stored = JSON.parse(row.value);
    } catch {
      return undefined;
    }
    if (stored?.type !== 'key' || typeof stored.key !== 'string') return undefined;
    const server = stored.metadata?.server;
    if (typeof server === 'string') {
      try {
        const url = new URL(server);
        if (`${url.origin}${url.pathname.replace(/\/+$/, '')}` !== 'https://opencode.ai/console') {
          return undefined;
        }
      } catch {
        return undefined;
      }
    }
    return stored.key.trim() || undefined;
  } catch {
    return undefined;
  } finally {
    try {
      db?.close();
    } catch {
      /* Ignore close failures on a corrupt database. */
    }
  }
}

function parseWindow(raw, meta) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  if (typeof raw.percent !== 'number' || !Number.isFinite(raw.percent)) return null;
  if (typeof raw.resetsAt !== 'string') return null;
  const resetsAtMs = Date.parse(raw.resetsAt);
  if (!Number.isFinite(resetsAtMs)) return null;
  return {
    ...meta,
    usedPercent: clampPercent(raw.percent),
    resetsAt: new Date(resetsAtMs).toISOString(),
  };
}

export async function readOpenCodeGoUsageLimits({
  env = process.env,
  home = homedir(),
  fetchImpl = globalThis.fetch,
  timeoutMs = 5000,
  now = () => Date.now(),
} = {}) {
  const checkedAt = checkedAtIso(now);
  const root = resolveOpenCodeDataDirs(env, home)[0];
  let authState;
  try {
    authState = readAuth(env, root);
  } catch (error) {
    return failed(checkedAt, error.message);
  }
  const entry = authState.auth['opencode-go'];
  const goKey =
    entry && typeof entry === 'object' && !Array.isArray(entry) && entry.type === 'api' && typeof entry.key === 'string'
      ? entry.key.trim()
      : typeof env.OPENCODE_API_KEY === 'string'
        ? env.OPENCODE_API_KEY.trim()
        : undefined;
  const storedKeys = authState.inline
    ? []
    : [readStoredKey(root, env, 'opencode'), readStoredKey(root, env, 'opencode-go')];
  const keys = [...new Set([...storedKeys, goKey].filter((key) => typeof key === 'string' && key.length > 0))];
  if (keys.length === 0) return unsupported(checkedAt);

  const request = (key) =>
    fetchImpl(OPENCODE_GO_USAGE_URL, {
      headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });

  let response;
  try {
    response = await request(keys[0]);
    for (const key of keys.slice(1)) {
      if (response.status !== 401 && response.status !== 403) break;
      response = await request(key);
    }
  } catch (error) {
    const timeout =
      error?.name === 'TimeoutError' || error?.name === 'AbortError' || error?.cause?.name === 'TimeoutError';
    return failed(
      checkedAt,
      timeout ? 'The OpenCode Go usage check timed out after 5 seconds.' : 'Could not reach OpenCode Go to read usage.',
    );
  }

  if (response.status === 403) return unsupported(checkedAt);
  if (response.status < 200 || response.status >= 300) {
    return failed(
      checkedAt,
      `OpenCode Go usage request failed (HTTP ${response.status}).${
        response.status === 401 ? ' Check the OpenCode Go API key.' : ''
      }`,
    );
  }
  let body;
  try {
    body = await response.json();
  } catch {
    return failed(checkedAt, 'GolemCode could not read the OpenCode Go usage response.');
  }
  const rolling = parseWindow(body?.usage?.rolling, {
    id: 'go_rolling',
    kind: 'session',
    label: 'Go session',
    windowDurationMins: 5 * 60,
  });
  const weekly = parseWindow(body?.usage?.weekly, {
    id: 'go_weekly',
    kind: 'weekly',
    label: 'Go weekly',
    windowDurationMins: 7 * 24 * 60,
  });
  const monthly = parseWindow(body?.usage?.monthly, {
    id: 'go_monthly',
    kind: 'monthly',
    label: 'Go monthly',
  });
  if (rolling === null || weekly === null || monthly === null) {
    return failed(checkedAt, 'GolemCode could not read the OpenCode Go usage response.');
  }
  return { checkedAt, windows: [rolling, weekly, monthly], unavailable: null };
}
