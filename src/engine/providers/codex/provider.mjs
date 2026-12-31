import { randomUUID } from 'node:crypto';
import { PROVIDER_ERROR_CODES, providerError } from '../contracts.mjs';
import {
  codexCapabilities,
  codexModelCatalog,
  codexPermissionPolicy,
  codexTurnInput,
  resolveCodexBinary,
} from './catalog.mjs';
import {
  codexPermissionReply,
  codexUserInputResponse,
  describeCodexServerRequest,
  mapCodexNotification,
  mapCodexTurnCompleted,
} from './events.mjs';
import { codexRateLimitsToLimits } from './limits.mjs';
import { CodexRpc } from './rpc.mjs';

const VERSION_PATTERN = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/;
const NOT_FOUND_PATTERN = /not found|no rollout|unknown thread|no such thread|does not exist/i;
const STEER_REJECTED_MESSAGE = 'This turn can no longer be steered.';
const COMPLETED_TURN_LIMIT = 100;
const ERROR_MESSAGE_LIMIT = 500;

function createdFrom(params) {
  for (const key of ['emittedAtMs', 'startedAtMs', 'completedAtMs']) {
    if (Number.isFinite(params?.[key])) return params[key];
  }
  return undefined;
}

function boundedError(error, fallback = 'Codex request failed.') {
  const message = error instanceof Error ? error.message : String(error ?? fallback);
  return new Error((message || fallback).slice(0, ERROR_MESSAGE_LIMIT));
}

function threadError(error, fallback = 'Codex could not find this thread.') {
  if (error instanceof Error && NOT_FOUND_PATTERN.test(error.message)) {
    return providerError(PROVIDER_ERROR_CODES.NOT_FOUND, fallback);
  }
  return boundedError(error);
}

function steerError(error) {
  const message = error instanceof Error ? error.message : String(error ?? '');
  if ((error && typeof error === 'object' && error.code !== undefined) || /steer|active turn/i.test(message)) {
    return providerError(PROVIDER_ERROR_CODES.REQUEST_GONE, STEER_REJECTED_MESSAGE);
  }
  return boundedError(error, 'Codex could not steer this turn.');
}

function threadMcpConfig(server) {
  if (!server) return {};
  return {
    config: {
      mcp_servers: {
        [server.name]: { url: server.url, http_headers: server.headers },
      },
    },
  };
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
    this.internalListeners = new Set();
    this.internalThreads = new Set();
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
    for (const listener of [...this.internalListeners]) {
      try {
        listener.onNotification?.(method, params);
      } catch {
        /* Internal generateText listeners must not break protocol handling. */
      }
    }
    if (method === 'serverRequest/resolved') {
      this.resolveServerRequest(params);
      return;
    }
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
      const turnId = typeof params.turn?.id === 'string' ? params.turn.id : '';
      if (turnId) {
        this.completedTurns.add(turnId);
        if (this.completedTurns.size > COMPLETED_TURN_LIMIT) {
          const oldest = this.completedTurns.values().next().value;
          this.completedTurns.delete(oldest);
        }
        const active = this.activeTurns.get(nativeThreadId);
        if (!active || active.turnId === turnId) this.activeTurns.delete(nativeThreadId);
      } else {
        this.activeTurns.delete(nativeThreadId);
      }
      const compaction = this.compactions.get(nativeThreadId);
      this.compactions.delete(nativeThreadId);
      const turnEvent = mapCodexTurnCompleted(params.turn, { threadId, compaction });
      if (compaction) {
        const created = createdFrom(params);
        const reason = compaction.reason ?? 'manual';
        if (params.turn?.status === 'failed' || params.turn?.status === 'interrupted') {
          this.emitEvent({
            type: 'compaction.failed',
            threadId,
            ...(created === undefined ? {} : { created }),
            reason,
            ...(compaction.inputId ? { inputId: compaction.inputId } : {}),
            error: {
              message:
                turnEvent?.error?.message ||
                (params.turn?.status === 'interrupted'
                  ? 'Codex stopped while compacting the thread.'
                  : 'Codex could not compact this thread.'),
            },
          });
        } else {
          this.emitEvent({
            type: 'compaction.completed',
            threadId,
            ...(created === undefined ? {} : { created }),
            reason,
            ...(compaction.inputId ? { inputId: compaction.inputId } : {}),
          });
        }
      }
      if (turnEvent) this.emitEvent(turnId ? { ...turnEvent, providerTurnId: turnId } : turnEvent);
      return;
    }

    const compaction = this.compactions.get(nativeThreadId);
    if (method === 'item/started' && params.item?.type === 'contextCompaction' && compaction) {
      return;
    }
    if (method === 'item/completed' && params.item?.type === 'contextCompaction' && compaction) {
      const created = createdFrom(params);
      this.emitEvent({
        type: 'compaction.completed',
        threadId,
        ...(created === undefined ? {} : { created }),
        reason: compaction.reason ?? 'manual',
        ...(compaction.inputId ? { inputId: compaction.inputId } : {}),
      });
      this.compactions.delete(nativeThreadId);
      return;
    }
    const events = mapCodexNotification(method, params, {
      threadId,
      nativeThreadId,
      compaction,
    });
    const turnId = typeof params.turnId === 'string' ? params.turnId : null;
    for (const event of events) this.emitEvent(turnId ? { ...event, providerTurnId: turnId } : event);
  }

  resolveServerRequest(params) {
    const requestId = params?.requestId ?? params?.id;
    if (requestId === undefined || requestId === null) return;
    const nativeThreadId = typeof params?.threadId === 'string' ? params.threadId : null;
    for (const [publicId, pending] of [...this.pendingRequests]) {
      if (pending.rpcId !== requestId) continue;
      if (nativeThreadId && pending.nativeThreadId && pending.nativeThreadId !== nativeThreadId) continue;
      this.pendingRequests.delete(publicId);
      const result =
        pending.kind === 'question'
          ? codexUserInputResponse({})
          : codexPermissionReply(pending.method, 'cancel', pending.params);
      pending.resolve(result);
      this.emitEvent(
        pending.kind === 'question'
          ? { type: 'question.resolved', threadId: pending.threadId, requestId: publicId, declined: true }
          : { type: 'permission.resolved', threadId: pending.threadId, requestId: publicId, decision: 'reject' },
      );
    }
  }

  handleServerRequest(method, params, rpcId) {
    const described = describeCodexServerRequest(method, params ?? {}, rpcId);
    if (!described) return Promise.resolve({ handled: false });
    const nativeThreadId =
      typeof params?.threadId === 'string'
        ? params.threadId
        : typeof params?.conversationId === 'string'
          ? params.conversationId
          : null;
    const threadId = nativeThreadId ? this.threadByNative.get(nativeThreadId) : null;
    if (!nativeThreadId || !threadId) return Promise.resolve({ handled: false });
    const publicId = described.request.id;
    return new Promise((resolve) => {
      this.pendingRequests.set(publicId, {
        rpcId,
        method,
        params: params ?? {},
        kind: described.kind,
        threadId,
        nativeThreadId,
        resolve: (result) => resolve({ handled: true, result }),
      });
      const created = createdFrom(params);
      this.emitEvent({
        type: described.kind === 'question' ? 'question.requested' : 'permission.requested',
        threadId,
        ...(created === undefined ? {} : { created }),
        request: described.request,
      });
    });
  }

  settlePendingRequests() {
    const pendingRequests = [...this.pendingRequests.values()];
    this.pendingRequests.clear();
    for (const pending of pendingRequests) {
      try {
        pending.resolve(
          pending.kind === 'question'
            ? codexUserInputResponse({})
            : codexPermissionReply(pending.method, 'cancel', pending.params),
        );
      } catch {
        /* Settling on exit is best effort. */
      }
    }
  }

  handleExit(error) {
    const failure = error instanceof Error ? error : new Error(String(error ?? 'Codex stopped.'));
    const message = (failure.message || 'Codex stopped.').slice(0, ERROR_MESSAGE_LIMIT);
    for (const listener of [...this.internalListeners]) {
      try {
        listener.onExit?.(failure);
      } catch {
        /* Internal exit settlement is best effort. */
      }
    }
    this.internalThreads.clear();
    const active = [...this.activeTurns.values()];
    this.activeTurns.clear();
    this.loaded.clear();
    this.completedTurns.clear();
    this.compactions.clear();
    this.settlePendingRequests();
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

  async usageLimits({ now = () => Date.now(), timeoutMs = 15_000 } = {}) {
    const checkedAt = new Date(now()).toISOString();
    const failed = (reason, message) => ({ checkedAt, windows: [], unavailable: { reason, message } });
    try {
      await this.start();
    } catch {
      return failed('probeFailed', 'Codex could not be started to read usage.');
    }
    try {
      const deadlineMs = now() + timeoutMs;
      const remainingMs = () => Math.max(0, deadlineMs - now());
      const accountResponse = await this.rpc.request(
        'account/read',
        { refreshToken: false },
        { timeout: remainingMs() },
      );
      const account = accountResponse?.account;
      if (!account) {
        return failed('unsupported', 'Codex is not signed in. Run `codex login` to see Codex limits.');
      }
      if (account.type !== 'chatgpt') {
        return failed('unsupported', 'Codex limits are available with a ChatGPT sign-in.');
      }
      const response = await this.rpc.request('account/rateLimits/read', null, {
        timeout: remainingMs(),
      });
      if (!response?.rateLimits || typeof response.rateLimits !== 'object') {
        return failed('probeFailed', 'Codex did not answer the usage request.');
      }
      return codexRateLimitsToLimits({
        snapshot: response.rateLimits,
        rateLimitsByLimitId: response.rateLimitsByLimitId,
        resetCredits: response.rateLimitResetCredits,
        checkedAt,
      });
    } catch (error) {
      const code = typeof error?.code === 'number' && Number.isFinite(error.code) ? error.code : null;
      return failed(
        'probeFailed',
        code === null ? 'Codex did not answer the usage request.' : `Codex could not read usage (JSON-RPC ${code}).`,
      );
    }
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

  async openThread({ threadId, nativeThreadId, directory, selection, permission, mcpServer } = {}) {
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
          ...threadMcpConfig(mcpServer),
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

  async startTurn({ threadId, nativeThreadId, selection, permission, message, mcpServer, requireIdleThread } = {}) {
    try {
      await this.start();
    } catch (error) {
      if (requireIdleThread) throw Object.assign(boundedError(error), { notDispatched: true });
      throw error;
    }
    if (typeof nativeThreadId !== 'string' || !nativeThreadId) {
      throw providerError(PROVIDER_ERROR_CODES.NOT_FOUND, 'Codex could not find this thread.');
    }
    if (typeof selection?.id !== 'string' || !selection.id) throw new Error('Choose a Codex model first.');
    const policy = codexPermissionPolicy(permission);
    this.registerThread(threadId, nativeThreadId);
    if (!this.loaded.has(nativeThreadId)) {
      try {
        const resumed = await this.rpc.request(
          'thread/resume',
          {
            threadId: nativeThreadId,
            excludeTurns: true,
            model: selection.id,
            approvalPolicy: policy.approvalPolicy,
            approvalsReviewer: policy.approvalsReviewer,
            sandbox: policy.sandbox,
            ...threadMcpConfig(mcpServer),
          },
          { timeout: 30_000 },
        );
        if (requireIdleThread && resumed?.thread?.status?.type === 'active') {
          throw providerError(
            PROVIDER_ERROR_CODES.THREAD_BUSY,
            'Wait for the Codex thread to finish before answering.',
          );
        }
      } catch (error) {
        if (error?.code === PROVIDER_ERROR_CODES.THREAD_BUSY) throw error;
        const failure = threadError(error);
        if (requireIdleThread) failure.notDispatched = true;
        throw failure;
      }
      this.loaded.add(nativeThreadId);
    }
    if (requireIdleThread && this.activeTurns.has(nativeThreadId)) {
      throw providerError(PROVIDER_ERROR_CODES.THREAD_BUSY, 'Wait for the Codex thread to finish before answering.');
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
      if (
        requireIdleThread &&
        Number.isInteger(error?.code) &&
        /already (?:running|active)|thread is busy|active turn/i.test(error.message)
      ) {
        throw providerError(PROVIDER_ERROR_CODES.THREAD_BUSY, 'Wait for the Codex thread to finish before answering.');
      }
      throw requireIdleThread && !Number.isInteger(error?.code) ? boundedError(error) : threadError(error);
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

  async respond({ threadId, nativeThreadId, requestId, decision, answers } = {}) {
    if (requestId === undefined || requestId === null) return;
    const pending = this.pendingRequests.get(requestId);
    if (!pending) return;
    if (threadId && pending.threadId && pending.threadId !== threadId) {
      throw providerError(PROVIDER_ERROR_CODES.NOT_FOUND, 'The request belongs to another chat.');
    }
    if (nativeThreadId && pending.nativeThreadId && pending.nativeThreadId !== nativeThreadId) {
      throw providerError(PROVIDER_ERROR_CODES.NOT_FOUND, 'The request belongs to another chat.');
    }
    this.pendingRequests.delete(requestId);
    const result =
      pending.kind === 'question'
        ? codexUserInputResponse(answers ?? {})
        : codexPermissionReply(pending.method, decision, pending.params);
    pending.resolve(result);
  }

  async steer({ threadId, nativeThreadId, steerId, message } = {}) {
    const active = this.activeTurns.get(nativeThreadId);
    if (!active?.turnId) {
      throw providerError(PROVIDER_ERROR_CODES.REQUEST_GONE, STEER_REJECTED_MESSAGE);
    }
    try {
      await this.rpc.request(
        'turn/steer',
        {
          threadId: nativeThreadId,
          expectedTurnId: active.turnId,
          input: codexTurnInput(message?.text, message?.files ?? []),
          clientUserMessageId: steerId,
        },
        { timeout: 30_000 },
      );
    } catch (error) {
      throw steerError(error);
    }
    this.emitEvent({
      type: 'steer.delivered',
      threadId: threadId ?? active.threadId,
      steerId,
    });
  }

  async compact({ threadId, nativeThreadId, inputId } = {}) {
    await this.start();
    if (typeof nativeThreadId !== 'string' || !nativeThreadId) {
      throw providerError(PROVIDER_ERROR_CODES.NOT_FOUND, 'Codex could not find this thread.');
    }
    if (threadId && !this.threadByNative.has(nativeThreadId)) {
      this.registerThread(threadId, nativeThreadId);
    }
    const targetThreadId = threadId ?? this.threadByNative.get(nativeThreadId);
    if (!targetThreadId) {
      throw providerError(PROVIDER_ERROR_CODES.NOT_FOUND, 'Codex could not find this thread.');
    }
    const compaction = { inputId, reason: 'manual' };
    this.compactions.set(nativeThreadId, compaction);
    this.emitEvent({
      type: 'compaction.started',
      threadId: targetThreadId,
      reason: 'manual',
      ...(inputId ? { inputId } : {}),
    });
    try {
      await this.rpc.request('thread/compact/start', { threadId: nativeThreadId }, { timeout: 30_000 });
    } catch (error) {
      const current = this.compactions.get(nativeThreadId);
      if (current === compaction) this.compactions.delete(nativeThreadId);
      throw threadError(error);
    }
  }

  async forkThread({ sourceThreadId, sourceNativeThreadId, targetThreadId } = {}) {
    await this.start();
    const sourceNative =
      typeof sourceNativeThreadId === 'string' && sourceNativeThreadId
        ? sourceNativeThreadId
        : typeof sourceThreadId === 'string'
          ? this.nativeByThread.get(sourceThreadId)
          : undefined;
    if (!sourceNative) {
      throw providerError(PROVIDER_ERROR_CODES.NOT_FOUND, 'Codex could not find this thread.');
    }
    if (typeof targetThreadId !== 'string' || !targetThreadId) {
      throw new Error('A target chat is required.');
    }
    let response;
    try {
      response = await this.rpc.request(
        'thread/fork',
        { threadId: sourceNative, excludeTurns: true },
        { timeout: 30_000 },
      );
    } catch (error) {
      throw threadError(error);
    }
    const nativeId = response?.thread?.id;
    if (typeof nativeId !== 'string' || !nativeId) throw new Error('Codex did not return a forked thread.');
    this.registerThread(targetThreadId, nativeId);
    this.loaded.add(nativeId);
    return { nativeThreadId: nativeId };
  }

  async removeThread({ threadId, nativeThreadId } = {}) {
    const mappedThread = typeof nativeThreadId === 'string' ? this.threadByNative.get(nativeThreadId) : undefined;
    const targetThreadId = typeof threadId === 'string' && threadId ? threadId : mappedThread;
    const mappedNative =
      typeof nativeThreadId === 'string' && nativeThreadId
        ? nativeThreadId
        : typeof targetThreadId === 'string'
          ? this.nativeByThread.get(targetThreadId)
          : undefined;
    if (this.rpc?.running && mappedNative) {
      try {
        await this.rpc.request('thread/delete', { threadId: mappedNative }, { timeout: 10_000 });
      } catch {
        /* Removing a local chat should succeed even if Codex forgot the thread. */
      }
    }
    if (mappedNative) {
      this.threadByNative.delete(mappedNative);
      this.activeTurns.delete(mappedNative);
      this.loaded.delete(mappedNative);
      this.compactions.delete(mappedNative);
    }
    if (typeof targetThreadId === 'string' && targetThreadId) {
      const previousNative = this.nativeByThread.get(targetThreadId);
      this.nativeByThread.delete(targetThreadId);
      if (previousNative && previousNative !== mappedNative) {
        this.threadByNative.delete(previousNative);
      }
    }
    for (const [publicId, pending] of [...this.pendingRequests]) {
      if (pending.threadId === targetThreadId || (mappedNative && pending.nativeThreadId === mappedNative)) {
        this.pendingRequests.delete(publicId);
        pending.resolve(
          pending.kind === 'question'
            ? codexUserInputResponse({})
            : codexPermissionReply(pending.method, 'cancel', pending.params),
        );
      }
    }
  }

  async generateText({ directory, selection, prompt, timeoutMs = 45_000 } = {}) {
    if (typeof directory !== 'string' || !directory.trim()) throw new Error('A workspace directory is required.');
    if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('A prompt is required.');
    if (typeof selection?.id !== 'string' || !selection.id.trim()) throw new Error('Choose a Codex model first.');
    await this.start();
    let started;
    try {
      started = await this.rpc.request(
        'thread/start',
        {
          cwd: directory,
          model: selection.id,
          ephemeral: true,
          approvalPolicy: 'never',
          approvalsReviewer: 'user',
          sandbox: 'read-only',
        },
        { timeout: 30_000 },
      );
    } catch (error) {
      throw boundedError(error, 'Codex could not start text generation.');
    }
    const nativeThreadId = started?.thread?.id;
    if (typeof nativeThreadId !== 'string' || !nativeThreadId) {
      throw new Error('Codex did not return a thread.');
    }
    this.internalThreads.add(nativeThreadId);

    let turnId = null;
    let settled = false;
    let timer;
    let resolveResult;
    let rejectResult;
    const result = new Promise((resolve, reject) => {
      resolveResult = resolve;
      rejectResult = reject;
    });
    const completedMessages = [];
    const deltas = new Map();
    const complete = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      this.internalListeners.delete(listener);
      this.internalThreads.delete(nativeThreadId);
      if (error) rejectResult(boundedError(error, 'Codex could not generate a reply.'));
      else resolveResult(value);
    };
    const listener = {
      onNotification: (method, params) => {
        if (!params || params.threadId !== nativeThreadId) return;
        if (
          method === 'item/agentMessage/delta' &&
          typeof params.itemId === 'string' &&
          typeof params.delta === 'string'
        ) {
          deltas.set(params.itemId, (deltas.get(params.itemId) ?? '') + params.delta);
          return;
        }
        if (method === 'item/completed' && params.item?.type === 'agentMessage') {
          const text = typeof params.item.text === 'string' ? params.item.text : (deltas.get(params.item.id) ?? '');
          completedMessages.push({ text, phase: params.item.phase ?? null });
          return;
        }
        if (method !== 'turn/completed') return;
        const status = params.turn?.status;
        if (status === 'completed') {
          const final = [...completedMessages].reverse().find((message) => message.phase === 'final_answer');
          const chosen = final ?? completedMessages.at(-1);
          const text = chosen?.text ?? [...deltas.values()].join('\n');
          complete(undefined, String(text ?? '').trim());
          return;
        }
        if (status === 'interrupted') {
          complete(new Error('The model stopped while generating a reply.'));
          return;
        }
        if (status === 'failed') {
          const message =
            typeof params.turn?.error?.message === 'string' && params.turn.error.message.trim()
              ? params.turn.error.message
              : 'The model could not generate a reply.';
          complete(new Error(message));
        }
      },
      onExit: (failure) => {
        complete(
          new Error(
            (failure instanceof Error ? failure.message : String(failure ?? 'Codex stopped.')) ||
              'Codex stopped while generating a reply.',
          ),
        );
      },
    };
    this.internalListeners.add(listener);
    timer = setTimeout(() => {
      if (turnId && this.rpc?.running) {
        void this.rpc
          .request('turn/interrupt', { threadId: nativeThreadId, turnId }, { timeout: 5_000 })
          .catch(() => {});
      }
      complete(new Error('The model did not reply in time.'));
    }, timeoutMs);
    timer.unref?.();

    try {
      let turnStart;
      try {
        turnStart = await this.rpc.request(
          'turn/start',
          {
            threadId: nativeThreadId,
            input: [{ type: 'text', text: prompt }],
            model: selection.id,
            ...(selection.variant ? { effort: selection.variant } : {}),
            approvalPolicy: 'never',
            approvalsReviewer: 'user',
            sandboxPolicy: { type: 'readOnly', networkAccess: false },
            summary: 'auto',
          },
          { timeout: 30_000 },
        );
      } catch (error) {
        complete(boundedError(error, 'Codex could not generate a reply.'));
        return await result;
      }
      turnId = typeof turnStart?.turn?.id === 'string' ? turnStart.turn.id : null;
      return await result;
    } finally {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        this.internalListeners.delete(listener);
        this.internalThreads.delete(nativeThreadId);
      }
      if (this.rpc?.running) {
        void this.rpc.request('thread/unsubscribe', { threadId: nativeThreadId }, { timeout: 5_000 }).catch(() => {});
      }
    }
  }

  close() {
    const rpc = this.rpc;
    const stopped = new Error('Codex is not running.');
    for (const listener of [...this.internalListeners]) {
      try {
        listener.onExit?.(stopped);
      } catch {
        /* Internal generateText cleanup is best effort. */
      }
    }
    this.internalListeners.clear();
    this.internalThreads.clear();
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
    this.settlePendingRequests();
    if (rpc) rpc.close();
  }
}
