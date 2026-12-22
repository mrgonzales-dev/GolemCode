import { spawn } from 'node:child_process';

const MAX_LINE_BYTES = 64 * 1024 * 1024;
const MAX_STDERR_CHARS = 8 * 1024;

export class CodexRpcError extends Error {
  constructor(message, { code, data, status } = {}) {
    super(message);
    this.name = 'CodexRpcError';
    if (code !== undefined) this.code = code;
    if (data !== undefined) this.data = data;
    if (status !== undefined) this.status = status;
  }
}

function boundedMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

export class CodexRpc {
  constructor({ binary, args = ['app-server'], env = process.env, cwd } = {}) {
    this.binary = binary;
    this.args = args;
    this.env = env;
    this.cwd = cwd;
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.notificationHandlers = new Set();
    this.requestHandlers = new Set();
    this.exitHandlers = new Set();
    this.stdoutBuffer = '';
    this.stderrTail = '';
  }

  get running() {
    return Boolean(this.child);
  }

  async start() {
    if (this.child) return;
    const env = { ...process.env, ...this.env, CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'GolemCode' };
    const child = spawn(this.binary, this.args, {
      env,
      cwd: this.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    this.stdoutBuffer = '';
    this.stderrTail = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (this.child === child) this.onStdout(chunk);
    });
    child.stderr.on('data', (chunk) => {
      if (this.child === child) this.stderrTail = (this.stderrTail + chunk).slice(-MAX_STDERR_CHARS);
    });
    child.on('exit', (code, signal) => {
      if (this.child === child) this.handleExit(code, signal);
    });
    await new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        child.off('spawn', onSpawn);
        child.off('error', onError);
        child.off('exit', onExit);
      };
      const onSpawn = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const onError = (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (this.child === child) this.child = null;
        reject(
          new CodexRpcError(
            error?.code === 'ENOENT'
              ? 'Install Codex CLI or set GOLEMCODE_CODEX_BIN to its executable.'
              : 'GolemCode could not launch Codex.',
          ),
        );
      };
      const onExit = (code, signal) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (this.child === child) this.child = null;
        reject(
          new CodexRpcError(`Codex exited${code !== null ? ' with code ' + code : signal ? ' (' + signal + ')' : ''}.`),
        );
      };
      child.once('spawn', onSpawn);
      child.once('error', onError);
      child.once('exit', onExit);
    });
    child.on('error', (error) => {
      if (this.child === child) this.fail(new CodexRpcError(`Codex process error: ${boundedMessage(error)}`));
    });
  }

  onNotification(handler) {
    this.notificationHandlers.add(handler);
    return () => this.notificationHandlers.delete(handler);
  }

  onRequest(handler) {
    this.requestHandlers.add(handler);
    return () => this.requestHandlers.delete(handler);
  }

  onExit(handler) {
    this.exitHandlers.add(handler);
    return () => this.exitHandlers.delete(handler);
  }

  onStdout(chunk) {
    this.stdoutBuffer += chunk;
    if (this.stdoutBuffer.length > MAX_LINE_BYTES) {
      this.fail(new CodexRpcError('Codex sent an oversized message.'));
      return;
    }
    let newline;
    while ((newline = this.stdoutBuffer.indexOf('\n')) !== -1) {
      let line = this.stdoutBuffer.slice(0, newline);
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (line.length > MAX_LINE_BYTES) {
        this.fail(new CodexRpcError('Codex sent an oversized message.'));
        return;
      }
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (!message || typeof message !== 'object') continue;
      this.dispatch(message);
    }
  }

  dispatch(message) {
    if (message.id !== undefined && message.method === undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) {
        pending.reject(
          new CodexRpcError(
            typeof message.error.message === 'string' ? message.error.message : 'Codex request failed.',
            { code: message.error.code, data: message.error.data },
          ),
        );
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (typeof message.method !== 'string') return;
    if (message.id !== undefined) {
      void this.handleIncomingRequest(message);
      return;
    }
    for (const handler of [...this.notificationHandlers]) {
      try {
        handler(message.method, message.params);
      } catch {
        /* Notification listener failures must not break the stream. */
      }
    }
  }

  async handleIncomingRequest(message) {
    let handled = false;
    let result;
    let error;
    for (const handler of [...this.requestHandlers]) {
      try {
        const outcome = await handler(message.method, message.params ?? {}, message.id);
        if (!outcome?.handled) continue;
        handled = true;
        if (outcome.error) {
          error = {
            code: Number.isInteger(outcome.error.code) ? outcome.error.code : -32000,
            message: typeof outcome.error.message === 'string' ? outcome.error.message : 'Error',
            ...(outcome.error.data !== undefined ? { data: outcome.error.data } : {}),
          };
        } else {
          result = outcome.result;
        }
        break;
      } catch (cause) {
        handled = true;
        error = { code: -32000, message: boundedMessage(cause) };
        break;
      }
    }
    if (!handled) {
      error = { code: -32601, message: `GolemCode does not handle ${message.method}.` };
    }
    if (!this.running) return;
    if (error) this.respondError(message.id, error);
    else this.respond(message.id, result === undefined ? null : result);
  }

  request(method, params, { timeout = 30_000 } = {}) {
    if (!this.running) return Promise.reject(new CodexRpcError('Codex is not running.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new CodexRpcError(`Codex did not answer ${method} in time.`));
      }, timeout);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      const frame = { jsonrpc: '2.0', id, method };
      if (params !== undefined) frame.params = params;
      if (!this.write(frame)) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new CodexRpcError('Codex is not running.'));
      }
    });
  }

  notify(method, params) {
    const frame = { jsonrpc: '2.0', method };
    if (params !== undefined) frame.params = params;
    return this.write(frame);
  }

  respond(id, result) {
    return this.write({ jsonrpc: '2.0', id, result });
  }

  respondError(id, error) {
    const payload = {
      code: Number.isInteger(error?.code) ? error.code : -32000,
      message: typeof error?.message === 'string' ? error.message : 'Error',
    };
    if (error?.data !== undefined) payload.data = error.data;
    return this.write({ jsonrpc: '2.0', id, error: payload });
  }

  write(frame) {
    const child = this.child;
    const stdin = child?.stdin;
    if (!child || !stdin || stdin.destroyed || !stdin.writable) return false;
    try {
      stdin.write(JSON.stringify(frame) + '\n');
      return true;
    } catch {
      return false;
    }
  }

  rejectPending(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  notifyExit(error) {
    for (const handler of [...this.exitHandlers]) {
      try {
        handler(error);
      } catch {
        /* Exit listener failures are ignored. */
      }
    }
  }

  handleExit(code, signal) {
    const child = this.child;
    this.child = null;
    this.stdoutBuffer = '';
    const tail = this.stderrTail.trim();
    const lastLine = tail ? tail.split(/\r?\n/).at(-1).slice(0, 300) : '';
    const error = new CodexRpcError(
      `Codex exited${code !== null ? ' with code ' + code : signal ? ' (' + signal + ')' : ''}.${lastLine ? ' ' + lastLine : ''}`,
    );
    this.rejectPending(error);
    this.notifyExit(error);
    if (child && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill();
      } catch {
        /* The process may already be gone. */
      }
    }
  }

  fail(error) {
    const child = this.child;
    this.child = null;
    this.stdoutBuffer = '';
    this.rejectPending(error);
    this.notifyExit(error);
    if (child && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill();
      } catch {
        /* The process may already be gone. */
      }
    }
  }

  close() {
    const child = this.child;
    this.child = null;
    this.stdoutBuffer = '';
    this.rejectPending(new CodexRpcError('Codex is not running.'));
    this.notificationHandlers.clear();
    this.requestHandlers.clear();
    this.exitHandlers.clear();
    if (child && child.exitCode === null && child.signalCode === null) {
      try {
        child.stdin?.end();
        child.kill();
      } catch {
        /* The process may already be gone. */
      }
    }
  }
}
