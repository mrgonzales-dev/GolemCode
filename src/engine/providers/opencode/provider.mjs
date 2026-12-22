import { randomUUID } from 'node:crypto';
import { PROVIDER_ERROR_CODES, providerError } from '../contracts.mjs';
import { OpenCode } from './adapter.mjs';
import {
  mapOpenCodeAnswers,
  mapOpenCodeEvent,
  mapOpenCodeForm,
  nativeSelection,
  opencodeCapabilities,
  opencodeModels,
  opencodePermissionRules,
} from './mapping.mjs';

const MAX_PENDING_CHILD_EVENTS = 500;
const MAX_CHILD_DEPTH = 5;
const MISSING_SESSION = 'The provider could not find this session. Start a new chat to continue.';
const ROOT_ONLY_EVENT_PREFIXES = [
  'session.text.',
  'session.reasoning.',
  'session.execution.',
  'session.inbox.',
  'session.compaction.',
];

function isRootOnlyEvent(type) {
  return ROOT_ONLY_EVENT_PREFIXES.some((prefix) => type.startsWith(prefix));
}

function messageIdOf(admitted) {
  const id = admitted?.data?.id ?? admitted?.id;
  return typeof id === 'string' ? id : null;
}

function notFoundError() {
  return providerError(PROVIDER_ERROR_CODES.NOT_FOUND, MISSING_SESSION);
}

function mapNotFound(error) {
  return error?.status === 404 ? notFoundError() : error;
}

function sessionOfEvent(event) {
  const data = event?.data ?? {};
  const session = data.form?.sessionID ?? data.sessionID;
  return typeof session === 'string' && session ? session : null;
}

export class OpenCodeProvider {
  constructor({ binary, client, instanceId = 'opencode', driver = 'opencode', displayName = 'OpenCode' } = {}) {
    this.client = client ?? new OpenCode(binary);
    this.instanceId = instanceId;
    this.driver = driver;
    this.displayName = displayName;
    this.capabilities = opencodeCapabilities(null);
    this.nativeToThread = new Map();
    this.threadToNative = new Map();
    this.pending = new Map();
    this.pendingEvents = new Map();
    this.parentLookups = new Map();
    this.resolving = new Set();
  }

  async catalog({ directory } = {}) {
    const result = await this.client.catalog(directory);
    const version = result?.version ?? null;
    const capabilities = opencodeCapabilities(version);
    this.capabilities = capabilities;
    return {
      instanceId: this.instanceId,
      driver: this.driver,
      displayName: this.displayName,
      version,
      status: 'ready',
      models: opencodeModels(result?.models ?? [], this.instanceId),
      capabilities,
    };
  }

  async connectEvents(handlers = {}, legacyOnLost) {
    const onEvent = typeof handlers === 'function' ? handlers : handlers?.onEvent;
    const onLost = typeof handlers === 'function' ? legacyOnLost : handlers?.onLost;
    const stream = await this.client.connectEvents(
      (event) => this.handleRawEvent(event, onEvent),
      (error) => onLost?.(error),
    );
    return { close: () => stream?.close?.() };
  }

  async openThread({ threadId, nativeThreadId, directory, selection, permission } = {}) {
    if (nativeThreadId) {
      this.registerThread(threadId, nativeThreadId);
      return { nativeThreadId };
    }
    const created = await this.client.create(
      directory,
      nativeSelection(selection),
      opencodePermissionRules(permission),
    );
    this.registerThread(threadId, created);
    return { nativeThreadId: created };
  }

  async startTurn({ threadId, nativeThreadId, selection, permission, message, mcpServer } = {}) {
    if (!nativeThreadId) throw providerError(PROVIDER_ERROR_CODES.NOT_FOUND, MISSING_SESSION);
    if (threadId && !this.threadToNative.has(threadId) && !this.nativeToThread.has(nativeThreadId)) {
      this.registerThread(threadId, nativeThreadId);
    }
    if (await this.client.active(nativeThreadId)) {
      throw providerError(PROVIDER_ERROR_CODES.THREAD_BUSY, 'This chat is still running. Try again shortly.');
    }
    try {
      await this.client.select(nativeThreadId, nativeSelection(selection));
      await this.client.setPermissions(nativeThreadId, opencodePermissionRules(permission));
      if (mcpServer) await this.client.ensureMcpServer(mcpServer);
    } catch (error) {
      if (error?.status === 404) throw providerError(PROVIDER_ERROR_CODES.NOT_FOUND, MISSING_SESSION);
      throw error;
    }
    const files = message?.files ?? [];
    const admitted = await this.client.prompt(nativeThreadId, {
      text: message?.text ?? '',
      ...(files.length ? { files } : {}),
    });
    return { messageId: messageIdOf(admitted) };
  }

  async stop({ nativeThreadId } = {}) {
    if (!nativeThreadId) throw providerError(PROVIDER_ERROR_CODES.NOT_FOUND, MISSING_SESSION);
    await this.client.stop(nativeThreadId);
  }

  async isThreadActive({ nativeThreadId } = {}) {
    return Boolean(await this.client.active(nativeThreadId));
  }

  resolveThreadNative(threadId, nativeThreadId, { allowUnregistered = false } = {}) {
    if (!nativeThreadId) {
      const mapped = threadId ? this.threadToNative.get(threadId) : undefined;
      if (!mapped) throw notFoundError();
      return mapped;
    }
    if (threadId) {
      const mappedByThread = this.threadToNative.get(threadId);
      const mappedByNative = this.nativeToThread.get(nativeThreadId);
      if (mappedByThread && mappedByThread !== nativeThreadId) throw notFoundError();
      if (mappedByNative && mappedByNative !== threadId) throw notFoundError();
      if (!mappedByThread && !mappedByNative) {
        if (!allowUnregistered) throw notFoundError();
        this.registerThread(threadId, nativeThreadId);
      }
    }
    return nativeThreadId;
  }

  async steer({ threadId, nativeThreadId, steerId, message } = {}) {
    const native = this.resolveThreadNative(threadId, nativeThreadId);
    const files = message?.files ?? [];
    const body = {
      text: message?.text ?? '',
      ...(files.length ? { files } : {}),
    };
    try {
      await this.client.steer(native, steerId, body);
    } catch (error) {
      throw mapNotFound(error);
    }
  }

  async cancelSteer({ threadId, nativeThreadId, steerId } = {}) {
    const native = this.resolveThreadNative(threadId, nativeThreadId);
    try {
      await this.client.cancelInbox(native, steerId);
    } catch (error) {
      throw mapNotFound(error);
    }
  }

  async compact({ threadId, nativeThreadId, inputId, selection } = {}) {
    const native = this.resolveThreadNative(threadId, nativeThreadId, { allowUnregistered: true });
    try {
      if (await this.isThreadActive({ nativeThreadId: native })) {
        throw providerError(PROVIDER_ERROR_CODES.THREAD_BUSY, 'This chat is still running. Try again shortly.');
      }
      await this.client.select(native, nativeSelection(selection));
      await this.client.compact(native, inputId);
    } catch (error) {
      throw mapNotFound(error);
    }
  }

  async respond({ threadId, requestId, decision, answers } = {}) {
    if (requestId === undefined || requestId === null) return;
    const pending = this.pending.get(requestId);
    if (!pending) return;
    if (threadId && pending.threadId && pending.threadId !== threadId) throw notFoundError();
    let value;
    let kind;
    if (pending.kind === 'permission') {
      kind = 'permission';
      value = ['once', 'always', 'reject'].includes(decision) ? decision : 'reject';
    } else if (pending.kind === 'question') {
      kind = 'form';
      value = answers == null ? null : mapOpenCodeAnswers(pending.form, answers);
    } else {
      return;
    }
    try {
      await this.client.reply(pending.nativeThreadId, kind, requestId, value);
    } catch (error) {
      if (error?.status === 404) this.pending.delete(requestId);
      throw mapNotFound(error);
    }
    this.pending.delete(requestId);
  }

  async forkThread({ sourceThreadId, sourceNativeThreadId, before, targetThreadId } = {}) {
    const sourceNative = this.resolveThreadNative(sourceThreadId, sourceNativeThreadId, {
      allowUnregistered: true,
    });
    let forked;
    try {
      forked = await this.client.fork(sourceNative, { before });
    } catch (error) {
      throw mapNotFound(error);
    }
    if (targetThreadId) this.registerThread(targetThreadId, forked);
    return { nativeThreadId: forked };
  }

  async removeThread({ threadId, nativeThreadId } = {}) {
    const mappedByThread = threadId ? this.threadToNative.get(threadId) : undefined;
    const mappedByNative = nativeThreadId ? this.nativeToThread.get(nativeThreadId) : undefined;
    if (threadId && mappedByThread && nativeThreadId && mappedByThread !== nativeThreadId) {
      throw notFoundError();
    }
    if (nativeThreadId && mappedByNative && threadId && mappedByNative !== threadId) {
      throw notFoundError();
    }
    const native = nativeThreadId || mappedByThread;
    if (!native) throw notFoundError();
    try {
      await this.client.remove(native);
    } catch (error) {
      if (error?.status !== 404) throw error;
    }
    const ownerThread = this.nativeToThread.get(native) ?? threadId;
    const nativeIds = new Set([native]);
    if (ownerThread) {
      for (const [sessionID, mappedThread] of this.nativeToThread) {
        if (mappedThread === ownerThread) nativeIds.add(sessionID);
      }
      if (this.threadToNative.get(ownerThread) === native) this.threadToNative.delete(ownerThread);
    }
    for (const [mappedThread, mappedNative] of this.threadToNative) {
      if (mappedNative === native) this.threadToNative.delete(mappedThread);
    }
    for (const sessionID of nativeIds) {
      this.nativeToThread.delete(sessionID);
      this.pendingEvents.delete(sessionID);
      this.parentLookups.delete(sessionID);
    }
    for (const [requestId, request] of this.pending) {
      if (nativeIds.has(request.nativeThreadId)) this.pending.delete(requestId);
    }
  }

  async generateText({ directory, selection, prompt, timeoutMs } = {}) {
    try {
      return await this.client.generateText({
        directory,
        model: nativeSelection(selection),
        prompt,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });
    } catch (error) {
      throw mapNotFound(error);
    }
  }

  async removeMcpServer({ name, directory } = {}) {
    try {
      await this.client.removeMcpServer({ name, directory });
    } catch (error) {
      if (error?.status === 404) return;
      throw error;
    }
  }

  configureBackgroundCompaction(enabled) {
    this.client.configureBackgroundCompaction?.(enabled);
  }

  close() {
    this.client.close?.();
  }

  registerThread(threadId, nativeThreadId) {
    if (!threadId || !nativeThreadId) return;
    const oldNative = this.threadToNative.get(threadId);
    if (oldNative && oldNative !== nativeThreadId) {
      if (this.nativeToThread.get(oldNative) === threadId) this.nativeToThread.delete(oldNative);
      this.pendingEvents.delete(oldNative);
    }
    const oldThread = this.nativeToThread.get(nativeThreadId);
    if (oldThread && oldThread !== threadId) this.threadToNative.delete(oldThread);
    this.nativeToThread.set(nativeThreadId, threadId);
    this.threadToNative.set(threadId, nativeThreadId);
    this.pendingEvents.delete(nativeThreadId);
  }

  registerSession(sessionID, threadId) {
    if (!sessionID || !threadId) return;
    if (this.nativeToThread.has(sessionID)) return;
    this.nativeToThread.set(sessionID, threadId);
  }

  handleRawEvent(raw, onEvent) {
    if (!raw?.type) return;
    const sessionID = sessionOfEvent(raw);
    if (!sessionID) return;
    const type = raw.type;
    const mappedThreadId = this.nativeToThread.get(sessionID);
    if (type === 'session.created') {
      if (mappedThreadId) return;
      const data = raw.data ?? {};
      const parent = data.parentID ?? data.info?.parentID;
      if (typeof parent === 'string' && parent !== sessionID) {
        const parentThread = this.nativeToThread.get(parent);
        if (parentThread) {
          this.registerSession(sessionID, parentThread);
          this.flushSession(sessionID, parentThread, onEvent);
          return;
        }
      }
    }
    if (mappedThreadId) {
      this.emitRaw(sessionID, mappedThreadId, raw, onEvent);
      return;
    }
    let buffered = this.pendingEvents.get(sessionID);
    if (!buffered) {
      buffered = [];
      this.pendingEvents.set(sessionID, buffered);
    }
    if (buffered.length < MAX_PENDING_CHILD_EVENTS) buffered.push(raw);
    if (!this.resolving.has(sessionID)) {
      this.resolving.add(sessionID);
      void this.resolveSession(sessionID, onEvent).finally(() => {
        this.resolving.delete(sessionID);
      });
    }
  }

  parentOf(sessionID) {
    let lookup = this.parentLookups.get(sessionID);
    if (!lookup) {
      lookup = Promise.resolve()
        .then(() => (typeof this.client.session === 'function' ? this.client.session(sessionID) : null))
        .then((info) => {
          const parent = info?.parentID ?? info?.info?.parentID;
          return typeof parent === 'string' ? parent : null;
        })
        .catch(() => null);
      this.parentLookups.set(sessionID, lookup);
    }
    return lookup;
  }

  async resolveSession(start, onEvent) {
    const chain = [];
    const visited = new Set();
    let current = start;
    let reachedThreadId;
    for (let level = 0; level <= MAX_CHILD_DEPTH; level += 1) {
      if (!current) break;
      const known = this.nativeToThread.get(current);
      if (known) {
        reachedThreadId = known;
        break;
      }
      if (level === MAX_CHILD_DEPTH || visited.has(current)) break;
      visited.add(current);
      chain.push(current);
      current = await this.parentOf(current);
    }
    if (reachedThreadId === undefined) {
      for (const sessionID of chain) this.pendingEvents.delete(sessionID);
      return;
    }
    for (const sessionID of chain.reverse()) {
      this.registerSession(sessionID, reachedThreadId);
      const threadId = this.nativeToThread.get(sessionID) ?? reachedThreadId;
      this.flushSession(sessionID, threadId, onEvent);
    }
  }

  flushSession(sessionID, threadId, onEvent) {
    const buffered = this.pendingEvents.get(sessionID);
    this.pendingEvents.delete(sessionID);
    if (!buffered?.length) return;
    for (const raw of buffered) this.emitRaw(sessionID, threadId, raw, onEvent);
  }

  emitRaw(sessionID, threadId, raw, onEvent) {
    const rootSession = this.threadToNative.get(threadId);
    if (rootSession && sessionID !== rootSession && isRootOnlyEvent(raw.type)) return;
    const data = raw.data ?? {};
    if (raw.type === 'permission.asked' && data.id !== undefined) {
      this.pending.set(data.id, { kind: 'permission', threadId, nativeThreadId: sessionID });
    } else if (raw.type === 'form.created' && data.form?.id !== undefined) {
      const mapped = mapOpenCodeForm(data.form);
      const supported = 'questions' in mapped && mapped.questions.length > 0;
      if (supported) {
        this.pending.set(data.form.id, { kind: 'question', threadId, nativeThreadId: sessionID, form: data.form });
      } else {
        this.pending.delete(data.form.id);
        this.declineForm(sessionID, data.form.id);
      }
    } else if (['permission.replied', 'form.replied', 'form.cancelled'].includes(raw.type)) {
      const requestId = data.requestID ?? data.id;
      if (requestId !== undefined && requestId !== null) this.pending.delete(requestId);
    }
    const mapped = mapOpenCodeEvent(raw, { threadId, sessionID, itemSessionID: sessionID });
    if (!mapped) return;
    onEvent?.({ ...mapped, id: mapped.id ?? randomUUID() });
  }

  declineForm(sessionID, requestId) {
    if (typeof this.client.reply !== 'function') return;
    try {
      void Promise.resolve(this.client.reply(sessionID, 'form', requestId, null)).catch(() => {});
    } catch {
      /* Declining an unsupported question is best effort. */
    }
  }
}
