import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CodexRpc, CodexRpcError } from '../src/engine/providers/codex/rpc.mjs';

const fixturePath = fileURLToPath(new URL('./fixtures/fake-codex-app-server.mjs', import.meta.url));

async function setup(t, config = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'golem-codex-rpc-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const configPath = join(dir, 'config.json');
  const logPath = join(dir, 'log.ndjson');
  await writeFile(configPath, JSON.stringify(config));
  const rpc = new CodexRpc({
    binary: process.execPath,
    args: [fixturePath],
    env: { ...process.env, FAKE_CODEX_CONFIG: configPath, FAKE_CODEX_LOG: logPath },
  });
  const readLog = async () => {
    try {
      const text = await readFile(logPath, 'utf8');
      return text
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    } catch {
      return [];
    }
  };
  const waitForLog = async (predicate) => {
    const deadline = Date.now() + 3000;
    for (;;) {
      const log = await readLog();
      if (predicate(log)) return log;
      if (Date.now() >= deadline) throw new Error('Timed out waiting for fixture log condition.');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  t.after(() => rpc.close());
  return { rpc, readLog, waitForLog };
}

async function waitFor(predicate) {
  const deadline = Date.now() + 3000;
  for (;;) {
    if (predicate()) return;
    if (Date.now() >= deadline) throw new Error('Timed out waiting for condition.');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('request responses, notifications, and request timeouts use JSONL framing', async (t) => {
  const { rpc, waitForLog } = await setup(t, {
    responses: { 'config/read': { config: { model: 'gpt' }, origins: {} } },
    ignore: ['hang'],
  });
  await rpc.start();
  assert.equal(rpc.running, true);
  const info = await rpc.request('initialize', { clientInfo: { name: 'GolemCode' } });
  assert.equal(info.userAgent, 'golemcode/0.179.0 (Test)');
  assert.equal(info.codexHome, '/tmp/codex');
  assert.equal(rpc.notify('initialized'), true);
  const config = await rpc.request('config/read', { includeLayers: false });
  assert.deepEqual(config, { config: { model: 'gpt' }, origins: {} });
  await assert.rejects(
    rpc.request('hang', {}, { timeout: 30 }),
    (error) => error instanceof CodexRpcError && /did not answer/.test(error.message),
  );
  const log = await waitForLog(
    (entries) =>
      entries.some((entry) => entry.method === 'initialized') &&
      entries.some((entry) => entry.method === 'config/read'),
  );
  assert.ok(log.some((entry) => entry.method === 'initialize' && entry.params?.clientInfo?.name === 'GolemCode'));
});

test('server requests reach onRequest and unhandled requests get -32601; responses are logged', async (t) => {
  const { rpc, waitForLog } = await setup(t, {
    responses: { ping: { pong: true } },
    afterRequest: {
      ping: [
        { serverRequest: { id: 9001, method: 'custom/request', params: { x: 1 } }, waitForResponse: true },
        { serverRequest: { id: 9002, method: 'other/request', params: {} } },
        { serverRequest: { id: 9003, method: 'throws/request', params: {} } },
      ],
    },
  });
  rpc.onRequest(async (method, params) => {
    if (method === 'custom/request') return { handled: true, result: { ok: true, params } };
    if (method === 'throws/request') throw new Error('boom');
    return { handled: false };
  });
  await rpc.start();
  assert.deepEqual(await rpc.request('ping', {}), { pong: true });
  const log = await waitForLog(
    (entries) =>
      entries.some((entry) => entry.id === 9001 && entry.result?.ok === true) &&
      entries.some((entry) => entry.id === 9002 && entry.error?.code === -32601) &&
      entries.some((entry) => entry.id === 9003 && entry.error?.code === -32000),
  );
  assert.deepEqual(log.find((entry) => entry.id === 9001).result, { ok: true, params: { x: 1 } });
  assert.equal(log.find((entry) => entry.id === 9002).error.message, 'GolemCode does not handle other/request.');
  assert.equal(log.find((entry) => entry.id === 9003).error.message, 'boom');
  assert.equal(typeof rpc.onNotification(() => {}) === 'function', true);
  assert.equal(rpc.respond(123456, { ignored: true }), true);
  assert.equal(rpc.respondError(123457, { code: -1, message: 'custom' }), true);
});

test('spawn ENOENT and process exit reject pending requests and call onExit', async (t) => {
  const missing = new CodexRpc({ binary: '/definitely/missing/codex-binary' });
  await assert.rejects(
    missing.start(),
    (error) =>
      error instanceof CodexRpcError &&
      error.message === 'Install Codex CLI or set GOLEMCODE_CODEX_BIN to its executable.',
  );
  assert.equal(missing.running, false);

  const { rpc } = await setup(t, {
    responses: { ping: { ok: true } },
    ignore: ['hang'],
    exitAfterRequest: 'ping',
  });
  let exited;
  rpc.onExit((error) => {
    exited = error;
  });
  await rpc.start();
  const pending = rpc.request('hang', {}, { timeout: 5000 });
  void rpc.request('ping', {}).catch(() => {});
  await assert.rejects(pending, (error) => error instanceof CodexRpcError);
  await waitFor(() => exited instanceof CodexRpcError);
  assert.equal(rpc.running, false);
  assert.match(exited.message, /exited/i);
});

test('malformed lines are ignored', async (t) => {
  const { rpc } = await setup(t, {
    rawBeforeResponses: ['not json', '{"jsonrpc":"2.0","id":99,"result":{}}'],
    responses: { 'config/read': { ok: true } },
  });
  await rpc.start();
  const info = await rpc.request('initialize', { clientInfo: { name: 'GolemCode' } });
  assert.equal(info.platformOs, 'linux');
  assert.deepEqual(await rpc.request('config/read', {}), { ok: true });
});
