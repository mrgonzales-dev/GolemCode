import { randomUUID } from 'node:crypto';
import { PROVIDER_ERROR_CODES, providerError } from '../contracts.mjs';
import {
  codexCapabilities,
  codexModelCatalog,
  codexPermissionPolicy,
  codexTurnInput,
  resolveCodexBinary,
} from './catalog.mjs';
import { mapCodexNotification, mapCodexTurnCompleted } from './events.mjs';
import { CodexRpc } from './rpc.mjs';

const VERSION_PATTERN = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/;
const NOT_FOUND_PATTERN = /not found|no rollout|unknown thread|no such thread|does not exist/i;
const COMPLETED_TURN_LIMIT = 100;
const ERROR_MESSAGE_LIMIT = 500;

function threadError(error, fallback = 'Codex could not find this thread.') {
  if (error instanceof Error && NOT_FOUND_PATTERN.test(error.message)) {
    return providerError(PROVIDER_ERROR_CODES.NOT_FOUND, fallback);
  }
  const message = error instanceof Error ? error.message : String(error ?? 'Codex request failed.');
  return new Error(message.slice(0, ERROR_MESSAGE_LIMIT));
}

export class CodexProvider {
  constructor({ binary, args, env, cwd, instanceId = 'codex', driver = 'codex', displayName = 'Codex', rpc } = {}) {
    this.binary = binary;
    this.args = args ?? ['app-server'];
    this.env = env ?? process.env;
    this.cwd = cwd;
    this.instanceId = instanceId;
    this.driver = driver;
    this.displayName = displayName;
    this.capabilities = codexCapabilities();
    this.injectedRpc = rpc ?? null;
    this.rpc = null;
    this.starting = null;
    this.version = null;
    this.codexHome = null;
    this.listeners = new Set();
    this.threadByNative = new Map();
    this.nativeByThread = new Map();
    this.loaded = new Set();
    this.activeTurns = new Map();
    this.completedTurns = new Set();
    this.compactions = new Map();
    this.pendingRequests = new Map();
  }

  bindRpc(rpc) {
    rpc.onNotification((method, params) => {
      if (this.rpc === rpc) this.handleNotification(method, params);
    });
    rpc.onRequest((method, params, id) => {
      if (this.rpc !== rpc) return Promise.resolve({ handled: false });
      return this.handleServerRequest(method, params, id);
    });
    rpc.onExit((error) => {
      if (this.rpc !== rpc) return;
      this.rpc = null;
      this.starting = null;
      this.version = null;
      this.codexHome = null;
      this.handleExit(error);
    });
  }

  registerThread(threadId, nativeThreadId) {
    if (typeof threadId !== 'string' || !threadId || typeof nativeThreadId !== 'string' || !nativeThreadId) return;
    const previousNative = this.nativeByThread.get(threadId);
    if (previousNative && previousNative !== nativeThreadId) this.threadByNative.delete(previousNative);
    const previousThread = this.threadByNative.get(nativeThreadId);
    if (previousThread && previousThread !== threadId) this.nativeByThread.delete(previousThread);
    this.nativeByThread.set(threadId, nativeThreadId);
    this.threadByNative.set(nativeThreadId, threadId);
  }

  emitEvent(event) {
    if (!event) return;
    const payload = event.id ? event : { id: randomUUID(), ...event };
    for (const listener of [...this.listeners]) {
      try {
        listener.onEvent(payload);
      } catch {
        /* One listener must not break other listeners. */
      }
    }
  }

  handleNotification(method, params) {
    if (!params || typeof params !== 'object') return;
    const nativeThreadId = typeof params.threadId === 'string' ? params.threadId : null;
    if (!nativeThreadId) return;
    const threadId = this.threadByNative.get(nativeThreadId);
    if (!threadId) return;

    if (method === 'turn/started') {
      const turnId = params.turn?.id;
      if (typeof turnId === 'string' && turnId && !this.completedTurns.has(turnId)) {
        this.activeTurns.set(nativeThreadId, { threadId, turnId });
      }
      return;
    }

    if (method === 'turn/completed') {
      const turnId = params.turn?.id;
      if (typeof turnId === 'string' && turnId) {
        this.completedTurns.add(turnId);
        if (this.completedTurns.size > COMPLETED_TURN_LIMIT) {
          const oldest = this.completedTurns.values().next().value;
          this.completedTurns.delete(oldest);
        }
        const active = this.activeTurns.get(nativeThreadId);
        if (!active || active.turnId === turnId) this.activeTurns.delete(nativeThreadId);
      }
      const compaction = this.compactions.get(nativeThreadId);
      this.compactions.delete(nativeThreadId);
      if (compaction) {
        const created = [params.emittedAtMs, params.startedAtMs, params.completedAtMs].find((value) =>
          Number.isFinite(value),
        );
        this.emitEvent({
          type: 'compaction.completed',
          threadId,
          ...(created === undefined ? {} : { created }),
          reason: compaction.reason ?? 'manual',
          ...(compaction.inputId ? { inputId: compaction.inputId } : {}),
        });
      }
      const turnEvent = mapCodexTurnCompleted(params.turn, { threadId, compaction });
      if (turnEvent) this.emitEvent(turnEvent);
      return;
    }

    const events = mapCodexNotification(method, params, {
      threadId,
      nativeThreadId,
      compaction: this.compactions.get(nativeThreadId),
    });
    for (const event of events) this.emitEvent(event);
  }

  handleServerRequest() {
    return Promise.resolve({ handled: false });
  }

  handleExit(error) {
    const failure = error instanceof Error ? error : new Error(String(error ?? 'Codex stopped.'));
    const message = (failure.message || 'Codex stopped.').slice(0, ERROR_MESSAGE_LIMIT);
    const active = [...this.activeTurns.values()];
    this.activeTurns.clear();
    this.loaded.clear();
    this.completedTurns.clear();
    this.compactions.clear();
    this.pendingRequests.clear();
    this.threadByNative.clear();
    this.nativeByThread.clear();
    for (const turn of active) {
      this.emitEvent({
        type: 'turn.completed',
        threadId: turn.threadId,
        status: 'failed',
        error: { message },
      });
    }
    for (const listener of [...this.listeners]) {
      try {
        listener.onLost(failure);
      } catch {
        /* A lost listener is best effort. */
      }
    }
  }

  async launch(rpc) {
    await rpc.start();
    const info = await rpc.request(
      'initialize',
      {
        clientInfo: { name: 'GolemCode', title: 'GolemCode', version: '0.1.0' },
        capabilities: { experimentalApi: true },
      },
      { timeout: 20_000 },
    );
    rpc.notify('initialized');
    const match = VERSION_PATTERN.exec(String(info?.userAgent ?? ''));
    this.version = match ? match[1] : null;
    this.codexHome = typeof info?.codexHome === 'string' ? info.codexHome : null;
    return { version: this.version, codexHome: this.codexHome };
  }

  start() {
    if (this.starting) return this.starting;
    const binary = resolveCodexBinary({ binary: this.binary, env: this.env });
    const rpc = this.injectedRpc ?? new CodexRpc({ binary, args: this.args, env: this.env, cwd: this.cwd });
    this.rpc = rpc;
    this.bindRpc(rpc);
    this.starting = this.launch(rpc).catch((error) => {
      if (this.rpc === rpc) this.close();
      throw error;
    });
    return this.starting;
  }

  async catalog() {
    await this.start();
    const account = await this.rpc.request('account/read', { refreshToken: false }, { timeout: 15_000 });
    if (!account?.account) {
      throw providerError(
        PROVIDER_ERROR_CODES.AUTH_REQUIRED,
        'Codex is not signed in. Run `codex login` and refresh models.',
      );
    }
    const models = [];
    let cursor;
    do {
      const response = await this.rpc.request(
        'model/list',
        cursor ? { includeHidden: false, cursor } : { includeHidden: false },
        { timeout: 15_000 },
      );
      if (Array.isArray(response?.data)) models.push(...response.data);
      cursor = response?.nextCursor ?? null;
    } while (cursor);
    return {
      instanceId: this.instanceId,
      driver: this.driver,
      displayName: this.displayName,
      version: this.version,
      status: 'ready',
      models: codexModelCatalog(models, { instanceId: this.instanceId, driver: this.driver }),
      capabilities: this.capabilities,
    };
  }

  async connectEvents({ onEvent, onLost } = {}) {
    await this.start();
    const listener = {
      onEvent: typeof onEvent === 'function' ? onEvent : () => {},
      onLost: typeof onLost === 'function' ? onLost : () => {},
    };
    this.listeners.add(listener);
    return { close: () => this.listeners.delete(listener) };
  }

  async openThread({ threadId, nativeThreadId, directory, selection, permission } = {}) {
    await this.start();
    if (typeof nativeThreadId === 'string' && nativeThreadId) {
      this.registerThread(threadId, nativeThreadId);
      return { nativeThreadId };
    }
    const policy = codexPermissionPolicy(permission);
    let response;
    try {
      response = await this.rpc.request(
        'thread/start',
        {
          cwd: directory,
          model: selection?.id,
          approvalPolicy: policy.approvalPolicy,
          approvalsReviewer: policy.approvalsReviewer,
          sandbox: policy.sandbox,
        },
        { timeout: 30_000 },
      );
    } catch (error) {
      throw threadError(error);
    }
    const nativeId = response?.thread?.id;
    if (typeof nativeId !== 'string' || !nativeId) throw new Error('Codex did not return a thread.');
    this.registerThread(threadId, nativeId);
    this.loaded.add(nativeId);
    return { nativeThreadId: nativeId };
  }

  async startTurn({ threadId, nativeThreadId, selection, permission, message } = {}) {
    await this.start();
    if (typeof nativeThreadId !== 'string' || !nativeThreadId) {
      throw providerError(PROVIDER_ERROR_CODES.NOT_FOUND, 'Codex could not find this thread.');
    }
    if (typeof selection?.id !== 'string' || !selection.id) throw new Error('Choose a Codex model first.');
    const policy = codexPermissionPolicy(permission);
    this.registerThread(threadId, nativeThreadId);
    if (!this.loaded.has(nativeThreadId)) {
      try {
        await this.rpc.request(
          'thread/resume',
          {
            threadId: nativeThreadId,
            excludeTurns: true,
            model: selection.id,
            approvalPolicy: policy.approvalPolicy,
            approvalsReviewer: policy.approvalsReviewer,
            sandbox: policy.sandbox,
          },
          { timeout: 30_000 },
        );
      } catch (error) {
        throw threadError(error);
      }
      this.loaded.add(nativeThreadId);
    }
    let response;
    try {
      response = await this.rpc.request(
        'turn/start',
        {
          threadId: nativeThreadId,
          input: codexTurnInput(message?.text, message?.files ?? []),
          model: selection.id,
          ...(selection.variant ? { effort: selection.variant } : {}),
          approvalPolicy: policy.approvalPolicy,
          approvalsReviewer: policy.approvalsReviewer,
          sandboxPolicy: policy.sandboxPolicy,
          summary: 'auto',
        },
        { timeout: 30_000 },
      );
    } catch (error) {
      throw threadError(error);
    }
    const turnId = response?.turn?.id;
    if (typeof turnId !== 'string' || !turnId) throw new Error('Codex did not return a turn.');
    if (!this.completedTurns.has(turnId)) this.activeTurns.set(nativeThreadId, { threadId, turnId });
    return { messageId: turnId };
  }

  async stop({ nativeThreadId } = {}) {
    const active = this.activeTurns.get(nativeThreadId);
    if (!active || !this.rpc) return;
    try {
      await this.rpc.request(
        'turn/interrupt',
        { threadId: nativeThreadId, turnId: active.turnId },
        { timeout: 15_000 },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error ?? 'Codex request failed.');
      throw new Error(message.slice(0, ERROR_MESSAGE_LIMIT));
    }
  }

  async isThreadActive({ nativeThreadId } = {}) {
    return this.activeTurns.has(nativeThreadId);
  }

  close() {
    const rpc = this.rpc;
    this.rpc = null;
    this.starting = null;
    this.version = null;
    this.codexHome = null;
    this.listeners.clear();
    this.threadByNative.clear();
    this.nativeByThread.clear();
    this.loaded.clear();
    this.activeTurns.clear();
    this.completedTurns.clear();
    this.compactions.clear();
    this.pendingRequests.clear();
    if (rpc) rpc.close();
  }
}
