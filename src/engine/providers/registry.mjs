import { PROVIDER_ERROR_CODES, providerError, selectionInstanceId } from './contracts.mjs';

const OPTIONAL_ROUTED_METHODS = new Set(['cancelSteer', 'removeMcpServer', 'usageLimits']);

function unavailableError() {
  return providerError(PROVIDER_ERROR_CODES.UNSUPPORTED, 'This provider is unavailable.');
}

export class ProviderRegistry {
  constructor(instances = []) {
    this.instances = new Map();
    this.activeForks = 0;
    for (const instance of instances) {
      const instanceId = instance?.instanceId;
      if (typeof instanceId !== 'string' || !instanceId.trim()) {
        throw new Error('Provider instance must have a non-empty instanceId.');
      }
      if (this.instances.has(instanceId)) {
        throw new Error(`Duplicate provider instance: ${instanceId}`);
      }
      this.instances.set(instanceId, instance);
    }
  }

  require(instanceId) {
    const instance = this.instances.get(instanceId);
    if (!instance) throw unavailableError();
    return instance;
  }

  list() {
    return [...this.instances.values()].map((instance) => ({
      instanceId: instance.instanceId,
      driver: instance.driver,
      displayName: instance.displayName,
      capabilities: instance.capabilities,
    }));
  }

  async catalog({ directory, disabledInstanceIds = new Set() } = {}) {
    const entries = [...this.instances.values()];
    const snapshots = await Promise.all(
      entries.map(async (instance) => {
        if (disabledInstanceIds.has(instance.instanceId)) {
          const { instanceId, driver, displayName, capabilities } = instance;
          return {
            instanceId,
            driver,
            displayName,
            capabilities,
            enabled: false,
            status: 'disabled',
            version: null,
            error: null,
            models: [],
          };
        }
        try {
          const snapshot = await instance.catalog({ directory });
          const models = (snapshot?.models ?? []).map((model) => ({
            ...model,
            instanceId: model.instanceId ?? instance.instanceId,
            driver: model.driver ?? instance.driver,
          }));
          return {
            instanceId: snapshot?.instanceId ?? instance.instanceId,
            driver: snapshot?.driver ?? instance.driver,
            displayName: snapshot?.displayName ?? instance.displayName,
            version: snapshot?.version ?? null,
            enabled: true,
            status: 'ready',
            error: null,
            models,
            capabilities: snapshot?.capabilities ?? instance.capabilities,
          };
        } catch (error) {
          return {
            instanceId: instance.instanceId,
            driver: instance.driver,
            displayName: instance.displayName,
            version: null,
            enabled: true,
            status: 'error',
            error: error?.message ?? String(error),
            models: [],
            capabilities: instance.capabilities,
          };
        }
      }),
    );
    return {
      models: snapshots.flatMap((snapshot) => snapshot.models),
      providers: snapshots,
    };
  }

  async connectEvents(instanceId, handlers = {}) {
    const instance = this.require(instanceId);
    if (typeof instance.connectEvents !== 'function') throw unavailableError();
    return instance.connectEvents(handlers);
  }

  async route(method, { instanceId, ...input } = {}) {
    const instance = this.require(instanceId);
    const fn = instance[method];
    if (typeof fn !== 'function') {
      if (OPTIONAL_ROUTED_METHODS.has(method)) return undefined;
      throw providerError(PROVIDER_ERROR_CODES.UNSUPPORTED, `Provider does not support ${method}.`);
    }
    return fn.call(instance, input);
  }

  openThread(input = {}) {
    return this.route('openThread', input);
  }

  startTurn(input = {}) {
    return this.route('startTurn', input);
  }

  steer(input = {}) {
    return this.route('steer', input);
  }

  cancelSteer(input = {}) {
    return this.route('cancelSteer', input);
  }

  stop(input = {}) {
    return this.route('stop', input);
  }

  compact(input = {}) {
    return this.route('compact', input);
  }

  respond(input = {}) {
    return this.route('respond', input);
  }

  async forkThread(input = {}) {
    this.activeForks += 1;
    try {
      return await this.route('forkThread', input);
    } finally {
      this.activeForks -= 1;
    }
  }

  removeThread(input = {}) {
    return this.route('removeThread', input);
  }

  isThreadActive(input = {}) {
    return this.route('isThreadActive', input);
  }

  generateText(input = {}) {
    const instanceId = selectionInstanceId(input.selection);
    return this.route('generateText', { ...input, instanceId });
  }

  removeMcpServer(input = {}) {
    return this.route('removeMcpServer', input);
  }

  usageLimits(input = {}) {
    return this.route('usageLimits', input);
  }

  configureBackgroundCompaction(enabled) {
    for (const instance of this.instances.values()) {
      instance.configureBackgroundCompaction?.(enabled);
    }
  }

  close() {
    for (const instance of this.instances.values()) {
      instance.close?.();
    }
  }
}
