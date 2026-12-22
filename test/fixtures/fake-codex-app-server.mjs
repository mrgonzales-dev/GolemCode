#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

let config = {};
if (process.env.FAKE_CODEX_CONFIG) {
  try {
    config = JSON.parse(readFileSync(process.env.FAKE_CODEX_CONFIG, 'utf8'));
  } catch {
    config = {};
  }
}

const logPath = process.env.FAKE_CODEX_LOG;
const logFrame = (frame) => {
  if (!logPath) return;
  try {
    appendFileSync(logPath, JSON.stringify(frame) + '\n');
  } catch {
    /* Logging is best effort in the fixture. */
  }
};

const writeFrame = (frame) =>
  new Promise((resolve) => {
    const line = (typeof frame === 'string' ? frame : JSON.stringify(frame)) + '\n';
    process.stdout.write(line, resolve);
  });

for (const raw of Array.isArray(config.rawBeforeResponses) ? config.rawBeforeResponses : []) {
  process.stdout.write(String(raw) + '\n');
}

const pendingServerResponses = new Map();
const responses = config.responses && typeof config.responses === 'object' ? config.responses : {};
const ignored = new Set(Array.isArray(config.ignore) ? config.ignore : []);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function defaultResult(method, params) {
  switch (method) {
    case 'initialize':
      return (
        config.initialize ?? {
          userAgent: 'golemcode/0.179.0 (Test)',
          codexHome: '/tmp/codex',
          platformFamily: 'unix',
          platformOs: 'linux',
        }
      );
    case 'account/read': {
      if (config.account === 'none') return { account: null, requiresOpenaiAuth: true };
      if (config.account && typeof config.account === 'object') {
        if ('account' in config.account || 'requiresOpenaiAuth' in config.account) return config.account;
        return { account: config.account, requiresOpenaiAuth: true };
      }
      return { account: { type: 'chatgpt', planType: 'plus' }, requiresOpenaiAuth: true };
    }
    case 'model/list': {
      const pages = Array.isArray(config.modelPages) ? config.modelPages : [];
      const index = params?.cursor ? Number.parseInt(String(params.cursor), 10) : 0;
      const page = pages[index];
      const data = Array.isArray(page) ? page : Array.isArray(page?.data) ? page.data : [];
      const nextCursor = index + 1 < pages.length ? String(index + 1) : null;
      return { data, nextCursor };
    }
    default:
      return undefined;
  }
}

async function runAfterRequest(method) {
  const entries = config.afterRequest?.[method];
  if (!Array.isArray(entries)) return;
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.delayMs) await delay(entry.delayMs);
    if (entry.exit) {
      process.exit(Number.isInteger(entry.exitCode) ? entry.exitCode : 0);
    }
    if (entry.serverRequest) {
      const request = entry.serverRequest;
      const frame = { jsonrpc: '2.0', id: request.id, method: request.method };
      if (request.params !== undefined) frame.params = request.params;
      if (entry.waitForResponse) {
        const response = new Promise((resolve) => pendingServerResponses.set(request.id, resolve));
        await writeFrame(frame);
        await response;
      } else {
        await writeFrame(frame);
      }
      continue;
    }
    if (typeof entry.method === 'string') {
      const frame = { jsonrpc: '2.0', method: entry.method };
      if (entry.params !== undefined) frame.params = entry.params;
      await writeFrame(frame);
    }
  }
}

async function sendResult(id, result) {
  await writeFrame({ jsonrpc: '2.0', id, result });
}

async function sendError(id, error) {
  await writeFrame({
    jsonrpc: '2.0',
    id,
    error: {
      code: Number.isInteger(error?.code) ? error.code : -32000,
      message: typeof error?.message === 'string' ? error.message : 'Error',
      ...(error?.data !== undefined ? { data: error.data } : {}),
    },
  });
}

async function handleRequest(message) {
  const { id, method, params } = message;
  if (ignored.has(method)) return;
  try {
    let result;
    if (Object.hasOwn(responses, method)) {
      const value = responses[method];
      if (
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        value.error &&
        typeof value.error === 'object' &&
        ('code' in value.error || 'message' in value.error)
      ) {
        await sendError(id, value.error);
        if (config.exitAfterRequest === method) {
          setTimeout(() => process.exit(0), 0);
        }
        return;
      }
      result = value;
    } else {
      result = await defaultResult(method, params);
      if (result === undefined) {
        await sendError(id, { code: -32601, message: `Unknown request ${method}` });
        if (config.exitAfterRequest === method) setTimeout(() => process.exit(0), 0);
        return;
      }
    }
    await sendResult(id, result);
  } catch (error) {
    await sendError(id, { code: -32000, message: error instanceof Error ? error.message : String(error) });
  }
  if (config.exitAfterRequest === method) {
    setTimeout(() => process.exit(0), 0);
    return;
  }
  void runAfterRequest(method);
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (!message || typeof message !== 'object') return;
  logFrame(message);
  if (message.id !== undefined && message.method === undefined) {
    const resolve = pendingServerResponses.get(message.id);
    if (resolve) {
      pendingServerResponses.delete(message.id);
      resolve(message);
    }
    return;
  }
  if (typeof message.method !== 'string') return;
  if (message.id === undefined) return;
  void handleRequest(message);
});
