import assert from 'node:assert/strict';
import { test } from 'node:test';
import { providerCapabilities } from '../src/engine/providers/contracts.mjs';
import { ProviderRegistry } from '../src/engine/providers/registry.mjs';

function makeInstance(overrides = {}) {
  const {
    instanceId = 'one',
    models = [],
    catalogError = null,
    driver = instanceId,
    displayName = instanceId.charAt(0).toUpperCase() + instanceId.slice(1),
    ...rest
  } = overrides;
  const calls = {
    catalog: [],
    connectEvents: [],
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
  const instance = {
    instanceId,
    driver,
    displayName,
    capabilities: providerCapabilities(),
    catalog: async (input) => {
      calls.catalog.push(input);
      if (catalogError) throw catalogError;
      return {
        instanceId,
        driver,
        displayName,
        version: null,
        status: 'ready',
        models,
        capabilities: instance.capabilities,
      };
    },
    connectEvents: async (input) => {
      calls.connectEvents.push(input);
      return {
        close: () => {
          instance.closeStreams += 1;
        },
      };
    },
    openThread: async (input) => {
      calls.openThread.push(input);
      return { nativeThreadId: input.nativeThreadId ?? `${instanceId}-native` };
    },
    startTurn: async (input) => {
      calls.startTurn.push(input);
      return { messageId: input.message?.id ?? null };
    },
    steer: async (input) => {
      calls.steer.push(input);
    },
    cancelSteer: async (input) => {
      calls.cancelSteer.push(input);
    },
    stop: async (input) => {
      calls.stop.push(input);
    },
    compact: async (input) => {
      calls.compact.push(input);
    },
    respond: async (input) => {
      calls.respond.push(input);
    },
    forkThread: async (input) => {
      calls.forkThread.push(input);
      return { nativeThreadId: `${instanceId}-fork` };
    },
    removeThread: async (input) => {
      calls.removeThread.push(input);
    },
    isThreadActive: async (input) => {
      calls.isThreadActive.push(input);
      return false;
    },
    generateText: async (input) => {
      calls.generateText.push(input);
      return `${instanceId}:${input.prompt}`;
    },
    removeMcpServer: async (input) => {
      calls.removeMcpServer.push(input);
    },
    configureBackgroundCompaction: (enabled) => {
      calls.configureBackgroundCompaction.push(enabled);
    },
    close: () => {
      calls.close.push();
      instance.closed = true;
    },
    calls,
    connectCalls: calls.connectEvents,
    closeStreams: 0,
    closed: false,
    ...rest,
  };
  return instance;
}

test('catalog merges models and isolates provider failure snapshots', async () => {
  const one = makeInstance({
    instanceId: 'one',
    models: [
      {
        id: 'a',
        instanceId: 'one',
        driver: 'one',
        providerID: 'one',
        providerName: 'One',
        name: 'A',
        variants: [],
        images: false,
      },
    ],
  });
  const two = makeInstance({ instanceId: 'two', catalogError: new Error('not signed in') });
  const registry = new ProviderRegistry([one, two]);
  const result = await registry.catalog({ directory: '/w' });
  assert.deepEqual(
    result.models.map((model) => model.id),
    ['a'],
  );
  assert.equal(result.providers.find((p) => p.instanceId === 'one').status, 'ready');
  assert.deepEqual(
    result.providers.find((p) => p.instanceId === 'two'),
    {
      instanceId: 'two',
      driver: 'two',
      displayName: 'Two',
      version: null,
      enabled: true,
      status: 'error',
      error: 'not signed in',
      models: [],
      capabilities: two.capabilities,
    },
  );
  assert.throws(() => new ProviderRegistry([one, makeInstance({ instanceId: 'one' })]), /duplicate provider instance/i);
});

test('catalog returns errors when every provider fails', async () => {
  const registry = new ProviderRegistry([makeInstance({ instanceId: 'one', catalogError: new Error('missing cli') })]);
  const result = await registry.catalog({ directory: '/w' });
  assert.deepEqual(result.models, []);
  assert.equal(result.providers[0].error, 'missing cli');
});

test('events and operations route only to the requested provider instance', async () => {
  const one = makeInstance({ instanceId: 'one' });
  const two = makeInstance({ instanceId: 'two' });
  const registry = new ProviderRegistry([one, two]);
  const stream = await registry.connectEvents('two', { onEvent: () => {}, onLost: () => {} });
  assert.equal(one.connectCalls.length, 0);
  assert.equal(two.connectCalls.length, 1);
  stream.close();
  assert.equal(two.closeStreams, 1);
  await assert.rejects(
    registry.connectEvents('missing', { onEvent() {}, onLost() {} }),
    (error) => error.code === 'provider.unsupported',
  );

  await registry.openThread({
    instanceId: 'one',
    threadId: 'c1',
    nativeThreadId: null,
    directory: '/w',
    selection: { instanceId: 'one', providerID: 'one', id: 'a' },
    permission: 'full-access',
  });
  await registry.startTurn({
    instanceId: 'one',
    threadId: 'c1',
    nativeThreadId: 'n1',
    directory: '/w',
    selection: { instanceId: 'one', providerID: 'one', id: 'a' },
    permission: 'full-access',
    message: { id: 'm1', text: 'hi', files: [] },
  });
  await registry.steer({
    instanceId: 'one',
    threadId: 'c1',
    nativeThreadId: 'n1',
    steerId: 's1',
    message: { text: 'more', files: [] },
  });
  await registry.cancelSteer({ instanceId: 'one', threadId: 'c1', nativeThreadId: 'n1', steerId: 's1' });
  await registry.stop({ instanceId: 'one', threadId: 'c1', nativeThreadId: 'n1' });
  await registry.compact({
    instanceId: 'one',
    threadId: 'c1',
    nativeThreadId: 'n1',
    inputId: 'in1',
    selection: { instanceId: 'one', providerID: 'one', id: 'a' },
  });
  await registry.respond({
    instanceId: 'one',
    threadId: 'c1',
    nativeThreadId: 'n1',
    requestId: 'r1',
    decision: 'once',
  });
  await registry.forkThread({
    instanceId: 'one',
    sourceThreadId: 'c1',
    sourceNativeThreadId: 'n1',
    before: null,
    targetThreadId: 'c2',
    directory: '/w',
    selection: { instanceId: 'one', providerID: 'one', id: 'a' },
    permission: 'full-access',
  });
  await registry.removeThread({ instanceId: 'one', threadId: 'c1', nativeThreadId: 'n1' });
  assert.equal(one.calls.openThread.length, 1);
  assert.equal('instanceId' in one.calls.openThread[0], false);
  assert.equal(one.calls.startTurn[0].message.text, 'hi');
  assert.equal(one.calls.cancelSteer.length, 1);
  assert.equal(two.calls.startTurn.length, 0);
  assert.equal(await registry.isThreadActive({ instanceId: 'one', nativeThreadId: 'n1' }), false);
  assert.equal(
    await registry.generateText({
      selection: { instanceId: 'two', providerID: 'two', id: 'b' },
      directory: '/w',
      prompt: 'summarize',
    }),
    'two:summarize',
  );
  assert.equal(two.calls.generateText.length, 1);
  await registry.removeMcpServer({ instanceId: 'two', name: 'srv', directory: '/w' });
  registry.configureBackgroundCompaction(false);
  registry.close();
  assert.equal(one.calls.configureBackgroundCompaction.length, 1);
  assert.equal(one.closed, true);
  assert.equal(two.closed, true);
});

test('list exposes instances, missing optional methods are no-ops, and models get instance identity', async () => {
  const bare = makeInstance({ instanceId: 'bare', models: [{ id: 'm', providerID: 'bare' }] });
  delete bare.cancelSteer;
  delete bare.removeMcpServer;
  delete bare.configureBackgroundCompaction;
  delete bare.close;
  const registry = new ProviderRegistry([bare]);
  assert.deepEqual(
    registry.list().map((entry) => entry.instanceId),
    ['bare'],
  );
  const result = await registry.catalog({ directory: '/w' });
  assert.equal(result.models[0].instanceId, 'bare');
  assert.equal(result.models[0].driver, 'bare');
  await registry.cancelSteer({ instanceId: 'bare', threadId: 'c1', nativeThreadId: 'n1', steerId: 's1' });
  await registry.removeMcpServer({ instanceId: 'bare', name: 'srv', directory: '/w' });
  registry.configureBackgroundCompaction(true);
  registry.close();
  assert.throws(() => new ProviderRegistry([makeInstance({ instanceId: '' })]), /non-empty/i);
});
