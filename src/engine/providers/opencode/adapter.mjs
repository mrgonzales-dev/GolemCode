import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { modelCatalog, supportsBackgroundCompaction, withoutBackgroundCompaction } from './catalog.mjs';
import { readEvents } from './events.mjs';

const execFileAsync = promisify(execFile);

export class OpenCode {
  constructor(binary = process.env.GOLEMCODE_OPENCODE_BIN) {
    const local = join(homedir(), '.opencode', 'bin', process.platform === 'win32' ? 'opencode.exe' : 'opencode');
    this.binary = binary || (existsSync(local) ? local : 'opencode');
    this.backgroundCompactionEnabled = true;
  }

  configureBackgroundCompaction(enabled) {
    this.backgroundCompactionEnabled = enabled;
  }

  start() {
    if (this.starting) return this.starting;
    const attempt = new AbortController();
    this.startAttempt = attempt;
    this.starting = this.launch(attempt.signal).catch((error) => {
      if (this.startAttempt === attempt) this.close();
      throw error;
    });
    return this.starting;
  }

  async launch(signal) {
    const password = randomBytes(32).toString('base64url');
    this.authorization = 'Basic ' + Buffer.from('opencode:' + password).toString('base64');
    const env = { ...process.env, OPENCODE_PASSWORD: password, FORCE_COLOR: '0' };
    delete env.OPENCODE_SERVER_PASSWORD;
    if (!this.backgroundCompactionEnabled) {
      const probe = await execFileAsync(this.binary, ['--version'], { timeout: 3000, signal }).catch(() => null);
      signal.throwIfAborted();
      if (supportsBackgroundCompaction(probe?.stdout.trim())) {
        const config = withoutBackgroundCompaction(env.OPENCODE_CONFIG_CONTENT);
        if (config !== undefined) env.OPENCODE_CONFIG_CONTENT = config;
      }
    }
    const child = spawn(this.binary, ['serve', '--hostname=127.0.0.1', '--port=0'], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    child.stderr.resume();

    await new Promise((resolve, reject) => {
      let output = '';
      const timer = setTimeout(
        () => reject(new Error('OpenCode did not start. Check that OpenCode 2 is installed.')),
        20_000,
      );
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(
          new Error(
            error.code === 'ENOENT'
              ? 'Install OpenCode 2 or set GOLEMCODE_OPENCODE_BIN to its executable.'
              : 'GolemCode could not launch OpenCode.',
          ),
        );
      });
      child.on('exit', () => {
        clearTimeout(timer);
        if (this.child === child) {
          this.child = undefined;
          this.starting = undefined;
          this.url = undefined;
        }
        reject(new Error('OpenCode exited. Check its installation and try reconnecting.'));
      });
      child.stdout.on('data', (chunk) => {
        if (this.url || this.child !== child) return;
        output = (output + chunk.toString()).slice(-8192);
        const address = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
        if (!address) return;
        this.url = address;
        clearTimeout(timer);
        resolve();
      });
    });

    const info = await this.request('/api/info');
    if (!/^v?2\./.test(info?.version ?? '')) {
      throw new Error('GolemCode requires OpenCode 2. Update your OpenCode installation.');
    }
    return info.version;
  }

  async request(path, { method = 'GET', body, timeout = 15_000 } = {}) {
    if (!this.url) throw new Error('OpenCode disconnected. Reconnect and try again.');
    const response = await fetch(this.url + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
      headers: { authorization: this.authorization, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
      const error = new Error('OpenCode returned HTTP ' + response.status + '.');
      error.status = response.status;
      throw error;
    }
    return response.status === 204 ? undefined : response.json();
  }

  async catalog(directory) {
    const version = await this.start();
    const location = '?' + new URLSearchParams({ 'location[directory]': directory });
    const deadline = Date.now() + 6500;
    let models;
    do {
      const [inventory, providers, defaultModel] = await Promise.all([
        this.request('/api/model' + location, { timeout: 15_000 }),
        this.request('/api/provider' + location, { timeout: 3000 }).catch(() => ({})),
        this.request('/api/model/default' + location, { timeout: 3000 }).catch(() => ({})),
      ]);
      models = modelCatalog(inventory.data ?? [], providers.data ?? [], defaultModel.data);
      if (models.length || Date.now() >= deadline) break;
      // A newly started OpenCode process returns empty lists while it activates providers.
      await delay(700);
    } while (Date.now() < deadline);
    return { version, models };
  }

  async connectEvents(onEvent, onLost) {
    await this.start();
    const controller = new AbortController();
    let timer;
    const close = () => {
      clearTimeout(timer);
      controller.abort();
    };
    let resolveReady;
    let rejectReady;
    const ready = new Promise((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    let everReady = false;
    let failures = 0;
    let lastError;
    let attemptStartedAt = 0;
    const backoff = [500, 1500, 4000];

    const attempt = async () => {
      const attemptAbort = new AbortController();
      attemptStartedAt = Date.now();
      const abortAttempt = () => attemptAbort.abort();
      controller.signal.addEventListener('abort', abortAttempt, { once: true });
      let connected = false;
      const resetTimer = () => {
        clearTimeout(timer);
        timer = setTimeout(() => attemptAbort.abort(), connected ? 45_000 : 12_000);
      };
      try {
        resetTimer();
        const response = await fetch(this.url + '/api/event', {
          redirect: 'error',
          signal: attemptAbort.signal,
          headers: { authorization: this.authorization, accept: 'text/event-stream' },
        });
        if (!response.ok || !response.body) throw new Error('Could not listen for OpenCode events.');
        await readEvents(
          response.body,
          (event) => {
            resetTimer();
            if (event.type === 'server.connected' && !connected) {
              connected = true;
              if (!everReady) {
                everReady = true;
                resolveReady();
              }
            }
            if (connected) onEvent(event);
          },
          resetTimer,
        );
        throw new Error('OpenCode closed the event stream.');
      } finally {
        clearTimeout(timer);
        controller.signal.removeEventListener('abort', abortAttempt);
      }
    };

    const run = async () => {
      for (;;) {
        if (controller.signal.aborted) {
          if (!everReady) rejectReady(new Error('OpenCode event stream closed.'));
          return;
        }
        try {
          await attempt();
        } catch (error) {
          if (controller.signal.aborted) {
            if (!everReady) rejectReady(new Error('OpenCode event stream closed.'));
            return;
          }
          lastError = error?.name === 'AbortError' ? new Error('OpenCode stopped sending events.') : error;
          if (Date.now() - attemptStartedAt > 10_000) failures = 0;
          if (failures >= backoff.length) {
            if (everReady) onLost(lastError);
            else rejectReady(lastError);
            return;
          }
          const wait = backoff[failures];
          failures += 1;
          await delay(wait, undefined, { signal: controller.signal }).catch(() => {});
        }
      }
    };

    void run();
    try {
      await ready;
    } catch (error) {
      close();
      throw error;
    }
    return { close };
  }

  async create(directory, model, permissions = []) {
    const result = await this.request('/api/session', {
      method: 'POST',
      body: { location: { directory }, model, permissions },
    });
    if (typeof result.data?.id !== 'string') throw new Error('OpenCode did not return a session.');
    return result.data.id;
  }

  setPermissions(id, permissions) {
    return this.request(this.sessionPath(id), { method: 'PATCH', body: { permissions } });
  }

  select(id, model) {
    return this.request(this.sessionPath(id, '/model'), { method: 'POST', body: { model } });
  }

  prompt(id, body) {
    return this.request(this.sessionPath(id, '/prompt'), { method: 'POST', body, timeout: 30_000 });
  }

  async generateText({ directory, model, prompt, timeoutMs = 45_000 } = {}) {
    if (typeof directory !== 'string' || !directory.trim()) {
      throw new Error('Text generation requires a directory.');
    }
    if (typeof prompt !== 'string' || !prompt.trim()) {
      throw new Error('Text generation requires a prompt.');
    }
    let sessionId;
    let events;
    let timer;
    let settled = false;
    let resolveOutcome;
    let rejectOutcome;
    const outcome = new Promise((resolve, reject) => {
      resolveOutcome = resolve;
      rejectOutcome = reject;
    });
    const texts = new Map();
    const settle = (error, text) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (error) rejectOutcome(error);
      else resolveOutcome(text);
    };
    timer = setTimeout(() => settle(new Error('The model did not generate a title in time.')), timeoutMs);
    try {
      events = await this.connectEvents(
        (event) => {
          const data = event?.data;
          if (!sessionId || data?.sessionID !== sessionId) return;
          if (event.type === 'session.text.ended' && typeof data.text === 'string') {
            texts.set(`${data.assistantMessageID ?? 'a'}:${data.ordinal ?? 0}`, data.text);
          } else if (event.type === 'session.execution.succeeded') {
            settle(null, [...texts.values()].join('\n').trim());
          } else if (event.type === 'session.execution.failed') {
            const message = String(data.error?.message || 'The model failed to generate a title.').slice(0, 300);
            settle(new Error(message));
          } else if (event.type === 'session.execution.interrupted') {
            settle(new Error('The model stopped while generating a title.'));
          }
        },
        (error) => settle(new Error(error?.message || 'The OpenCode event stream was lost.')),
      );
      if (settled) return await outcome;
      sessionId = await this.create(directory, model, [{ action: '*', resource: '*', effect: 'deny' }]);
      if (settled) return await outcome;
      await this.prompt(sessionId, { text: prompt });
      return await outcome;
    } finally {
      if (timer) clearTimeout(timer);
      events?.close();
      if (sessionId) await this.remove(sessionId).catch(() => {});
    }
  }

  steer(id, inboxID, body) {
    return this.request(this.sessionPath(id, '/prompt'), {
      method: 'POST',
      body: { ...body, id: inboxID, delivery: 'steer' },
      timeout: 30_000,
    });
  }

  cancelInbox(id, inboxID) {
    return this.request(this.sessionPath(id, '/inbox/' + encodeURIComponent(inboxID)), { method: 'DELETE' });
  }

  compact(id, inputID) {
    return this.request(this.sessionPath(id, '/compact'), { method: 'POST', body: { id: inputID } });
  }

  mcpPath(name, directory) {
    return (
      '/api/experimental/mcp/' + encodeURIComponent(name) + '?location%5Bdirectory%5D=' + encodeURIComponent(directory)
    );
  }

  async ensureMcpServer({ name, directory, url, headers }) {
    await this.request(this.mcpPath(name, directory), {
      method: 'PUT',
      body: {
        config: {
          type: 'remote',
          url,
          headers,
          protocol: 'legacy',
          oauth: false,
        },
      },
      timeout: 30_000,
    });
  }

  async removeMcpServer({ name, directory }) {
    try {
      await this.request(this.mcpPath(name, directory), { method: 'DELETE' });
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }

  async fork(id, { before } = {}) {
    const result = await this.request(this.sessionPath(id, '/fork'), {
      method: 'POST',
      body: before ? { before } : {},
      timeout: 30_000,
    });
    if (typeof result?.data?.id !== 'string') throw new Error('OpenCode did not return a forked session.');
    return result.data.id;
  }

  remove(id) {
    return this.request(this.sessionPath(id), { method: 'DELETE' });
  }

  stop(id) {
    return this.request(this.sessionPath(id, '/interrupt'), { method: 'POST' });
  }

  async active(id) {
    const sessions = await this.request('/api/session/active');
    return Object.hasOwn(sessions, id);
  }

  async session(id) {
    const result = await this.request(this.sessionPath(id));
    return result.data ?? result;
  }

  reply(session, kind, id, value) {
    const path = this.sessionPath(session, '/' + kind + '/' + encodeURIComponent(id));
    if (kind === 'form' && value === null) return this.request(path, { method: 'DELETE' });
    const body = kind === 'permission' ? { decision: value } : { answer: value };
    return this.request(path + '/reply', { method: 'POST', body });
  }

  sessionPath(id, suffix = '') {
    return '/api/session/' + encodeURIComponent(id) + suffix;
  }

  close() {
    this.startAttempt?.abort();
    this.startAttempt = undefined;
    this.child?.kill();
    this.child = undefined;
    this.url = undefined;
    this.starting = undefined;
  }
}
