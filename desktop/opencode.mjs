import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function supportsBackgroundCompaction(version) {
  const parts = /^(?:opencode\s+)?v?2\.(\d+)\.(\d+)/i.exec(version);
  return Boolean(parts && (Number(parts[1]) > 3 || (Number(parts[1]) === 3 && Number(parts[2]) >= 1)));
}

export function withoutBackgroundCompaction(inlineConfig) {
  const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  try {
    const config = JSON.parse(inlineConfig || '{}');
    if (!object(config) || (config.compaction !== undefined && !object(config.compaction))) return undefined;
    return JSON.stringify({ ...config, compaction: { ...config.compaction, background: false } });
  } catch {
    return undefined;
  }
}

export async function readEvents(body, onEvent, onChunk = () => {}) {
  let line = '';
  let data = [];
  for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
    onChunk();
    line += chunk;
    if (line.length > 8_000_000) throw new Error('OpenCode sent an oversized event.');
    let newline;
    while ((newline = line.indexOf('\n')) !== -1) {
      const field = line.slice(0, newline).replace(/\r$/, '');
      line = line.slice(newline + 1);
      if (field.startsWith('data:')) data.push(field.slice(5).replace(/^ /, ''));
      if (field === '' && data.length) {
        let event;
        try {
          event = JSON.parse(data.join('\n'));
        } catch {
          /* Skip invalid frames. */
        }
        data = [];
        if (event?.type) onEvent(event);
      }
    }
  }
}

// Providers GolemCode does not offer in the picker.
const HIDDEN_PROVIDERS = new Set(['ollama']);

export function modelCatalog(models, providers, defaultModel) {
  const names = new Map(providers.map((provider) => [provider.id, provider.name]));
  return models
    .filter(
      (model) => model.enabled !== false && model.status !== 'deprecated' && !HIDDEN_PROVIDERS.has(model.providerID),
    )
    .map((model) => ({
      id: model.id,
      providerID: model.providerID,
      name: model.name || model.id,
      providerName: names.get(model.providerID) || model.providerID,
      variants: (model.variants ?? []).map((variant) => variant.id),
      images: Boolean(model.capabilities?.input?.includes('image')),
      isDefault: model.id === defaultModel?.id && model.providerID === defaultModel?.providerID,
    }))
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
}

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
