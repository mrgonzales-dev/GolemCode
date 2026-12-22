import { randomUUID } from 'node:crypto';
import { Chat } from '../../src/engine/chat/index.mjs';
import { ProviderRegistry } from '../../src/engine/providers/registry.mjs';
import { PROVIDER_ERROR_CODES, providerCapabilities, providerError } from '../../src/engine/providers/contracts.mjs';

const defaultModel = { id: 'demo', providerID: 'test', name: 'Demo', variants: [], images: false };

export function createProviderHarness({
  instanceId = 'opencode',
  driver = instanceId,
  displayName = 'Test',
  models = [defaultModel],
  capabilities,
  ...stateOverrides
} = {}) {
  const mergedCapabilities = providerCapabilities(capabilities ?? {});
  const listeners = new Set();
  const calls = {
    catalog: [],
    openThread: [],
    startTurn: [],
    steer: [],
    cancelSteer: [],
    stop: [],
    compact: [],
    respond: [],
    forkThread: [],
    removeThread: [],
    isThreadActive: [],
    generateText: [],
    removeMcpServer: [],
    configureBackgroundCompaction: [],
    close: [],
  };
  const state = {
    models,
    catalogError: null,
    version: '2.6.4',
    nextNativeId: 'native',
    n: 0,
    startTurnError: null,
    startTurnGate: null,
    startTurnHook: null,
    steerError: null,
    steerHook: null,
    stopError: null,
    compactError: null,
    compactHandler: null,
    respondError: null,
    removeThreadError: null,
    removeMcpError: null,
    active: false,
    generatedText: 'summary',
    lastThreadId: null,
    ...stateOverrides,
  };

  const provider = {
    instanceId,
    driver,
    displayName,
    capabilities: mergedCapabilities,
    async catalog({ directory } = {}) {
      calls.catalog.push({ directory });
      if (typeof state.catalogError === 'function') {
        const error = state.catalogError({ directory });
        if (error) throw error;
      } else if (state.catalogError) {
        throw state.catalogError;
      }
      return {
        instanceId,
        driver,
        displayName,
        version: state.version,
        status: 'ready',
        error: null,
        models: (state.models ?? []).map((model) => ({
          ...model,
          instanceId: model.instanceId ?? instanceId,
          driver: model.driver ?? driver,
        })),
        capabilities: provider.capabilities,
      };
    },
    async connectEvents({ onEvent, onLost } = {}) {
      const entry = { onEvent, onLost };
      listeners.add(entry);
      state.lastListener = entry;
      return {
        close() {
          listeners.delete(entry);
        },
      };
    },
    async openThread(input) {
      calls.openThread.push(input);
      state.lastThreadId = input.threadId;
      if (typeof state.openThreadHook === 'function') await state.openThreadHook(input, calls.openThread.length);
      if (state.openThreadError) {
        const error =
          typeof state.openThreadError === 'function' ? state.openThreadError(input) : state.openThreadError;
        if (error) throw error;
      }
      const configured =
        typeof state.nextNativeId === 'function'
          ? state.nextNativeId(input, calls.openThread.length)
          : state.nextNativeId;
      const nativeThreadId = input.nativeThreadId ?? configured ?? 'native';
      return { nativeThreadId };
    },
    async startTurn(input) {
      calls.startTurn.push(input);
      state.lastThreadId = input.threadId;
      if (state.startTurnGate) await state.startTurnGate;
      if (typeof state.startTurnError === 'function') {
        const error = state.startTurnError(input, calls.startTurn.length);
        if (error) throw error;
      } else if (state.startTurnError) {
        throw state.startTurnError;
      }
      await state.startTurnHook?.(input, calls.startTurn.length);
      state.n += 1;
      return { messageId: state.messageId ?? 'msg_' + state.n };
    },
    async steer(input) {
      calls.steer.push(input);
      state.lastThreadId = input.threadId;
      if (typeof state.steerError === 'function') {
        const error = state.steerError(input, calls.steer.length);
        if (error) throw error;
      } else if (state.steerError) {
        throw state.steerError;
      }
      await state.steerHook?.(input, calls.steer.length);
    },
    async cancelSteer(input) {
      calls.cancelSteer.push(input);
    },
    async stop(input) {
      calls.stop.push(input);
      if (state.stopError) throw state.stopError;
    },
    async compact(input) {
      calls.compact.push(input);
      state.lastThreadId = input.threadId;
      if (state.compactError) throw state.compactError;
      await state.compactHandler?.(input);
    },
    async respond(input) {
      calls.respond.push(input);
      if (state.respondError) throw state.respondError;
    },
    async forkThread(input) {
      calls.forkThread.push(input);
      return { nativeThreadId: state.forkNativeId ?? 'forked-' + calls.forkThread.length };
    },
    async removeThread(input) {
      calls.removeThread.push(input);
      if (state.removeThreadError) throw state.removeThreadError;
    },
    async isThreadActive(input) {
      calls.isThreadActive.push(input);
      if (state.activeGate) await state.activeGate;
      if (state.activeError) throw state.activeError;
      if (typeof state.active === 'function') return Boolean(state.active(input));
      return Boolean(state.active);
    },
    async generateText(input) {
      calls.generateText.push(input);
      if (typeof state.generatedText === 'function') return state.generatedText(input);
      return state.generatedText;
    },
    async removeMcpServer(input) {
      calls.removeMcpServer.push(input);
      if (state.removeMcpError) throw state.removeMcpError;
    },
    configureBackgroundCompaction(enabled) {
      calls.configureBackgroundCompaction.push(enabled);
      provider.capabilities = { ...provider.capabilities, backgroundCompaction: Boolean(enabled) };
    },
    close() {
      calls.close.push(true);
    },
  };

  const registry = new ProviderRegistry([provider]);

  const emit = (type, fields = {}, meta = {}) => {
    const threadId = meta.threadId ?? fields.threadId ?? state.lastThreadId;
    const event = {
      id: meta.id ?? randomUUID(),
      type,
      threadId,
      ...(meta.created !== undefined ? { created: meta.created } : {}),
      ...fields,
    };
    if (threadId !== undefined) event.threadId = threadId;
    for (const entry of [...listeners]) entry.onEvent(event);
    return event;
  };

  const lose = (error = new Error('lost')) => {
    for (const entry of [...listeners]) entry.onLost?.(error);
  };

  return { provider, registry, calls, state, emit, lose };
}

export function createChatHarness({ path, directory, publish = () => {}, mcp = null, ...options } = {}) {
  const harness = createProviderHarness(options);
  const chat = new Chat(harness.registry, path, directory, publish, mcp);
  return { ...harness, chat };
}

export { PROVIDER_ERROR_CODES, providerError };
