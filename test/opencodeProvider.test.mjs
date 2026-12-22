import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OpenCodeProvider } from '../src/engine/providers/opencode/provider.mjs';
import { mapOpenCodeForm, opencodePermissionRules } from '../src/engine/providers/opencode/mapping.mjs';

const selection = { providerID: 'openai', id: 'm' };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function makeClient(overrides = {}) {
  const calls = {
    catalog: [],
    connectEvents: [],
    create: [],
    active: [],
    select: [],
    setPermissions: [],
    prompt: [],
    steer: [],
    cancelInbox: [],
    compact: [],
    stop: [],
    generateText: [],
    ensureMcpServer: [],
    removeMcpServer: [],
    fork: [],
    remove: [],
    session: [],
    reply: [],
    close: [],
    streamClose: [],
    configureBackgroundCompaction: [],
  };
  let onRaw;
  let onLost;
  const client = {
    calls,
    async catalog(directory) {
      calls.catalog.push(directory);
      return {
        version: '2.6.4',
        models: [
          { id: 'm', providerID: 'openai', providerName: 'OpenAI', name: 'M', variants: ['high'], images: true },
        ],
      };
    },
    async connectEvents(onEvent, lost) {
      calls.connectEvents.push();
      onRaw = onEvent;
      onLost = lost;
      return {
        close() {
          calls.streamClose.push(true);
        },
      };
    },
    async create(...args) {
      calls.create.push(args);
      return 'ses_1';
    },
    async active(id) {
      calls.active.push(id);
      return false;
    },
    async select(...args) {
      calls.select.push(args);
    },
    async setPermissions(...args) {
      calls.setPermissions.push(args);
    },
    async prompt(...args) {
      calls.prompt.push(args);
      return { data: { id: 'msg_1' } };
    },
    async steer(...args) {
      calls.steer.push(args);
    },
    async cancelInbox(...args) {
      calls.cancelInbox.push(args);
    },
    async compact(...args) {
      calls.compact.push(args);
    },
    async stop(...args) {
      calls.stop.push(args);
    },
    async generateText(...args) {
      calls.generateText.push(args);
      return 'generated';
    },
    async ensureMcpServer(...args) {
      calls.ensureMcpServer.push(args);
    },
    async removeMcpServer(...args) {
      calls.removeMcpServer.push(args);
    },
    async fork(...args) {
      calls.fork.push(args);
      return 'ses_fork';
    },
    async remove(...args) {
      calls.remove.push(args);
    },
    async session(id) {
      calls.session.push(id);
      return null;
    },
    async reply(...args) {
      calls.reply.push(args);
    },
    configureBackgroundCompaction(enabled) {
      calls.configureBackgroundCompaction.push(enabled);
    },
    close() {
      calls.close.push(true);
    },
    emit(event) {
      onRaw?.(event);
    },
    lose(error) {
      onLost?.(error);
    },
    ...overrides,
  };
  return client;
}

test('constructor identity and catalog maps models and updates version capabilities', async () => {
  const client = makeClient();
  const provider = new OpenCodeProvider({ client });
  assert.equal(provider.instanceId, 'opencode');
  assert.equal(provider.driver, 'opencode');
  assert.equal(provider.displayName, 'OpenCode');
  assert.equal(provider.capabilities.backgroundCompaction, false);
  assert.equal(provider.capabilities.forkBeforeTurn, true);
  assert.equal(provider.capabilities.steer, undefined);

  const snapshot = await provider.catalog({ directory: '/w' });
  assert.deepEqual(client.calls.catalog, ['/w']);
  assert.equal(snapshot.instanceId, 'opencode');
  assert.equal(snapshot.driver, 'opencode');
  assert.equal(snapshot.displayName, 'OpenCode');
  assert.equal(snapshot.version, '2.6.4');
  assert.equal(snapshot.status, 'ready');
  assert.deepEqual(snapshot.models, [
    {
      id: 'm',
      providerID: 'openai',
      providerName: 'OpenAI',
      name: 'M',
      variants: ['high'],
      images: true,
      instanceId: 'opencode',
      driver: 'opencode',
    },
  ]);
  assert.equal(provider.capabilities.backgroundCompaction, true);
  assert.equal(provider.capabilities.forkBeforeTurn, true);
  assert.equal(snapshot.capabilities, provider.capabilities);

  const custom = new OpenCodeProvider({ client, instanceId: 'work', displayName: 'Work OpenCode' });
  assert.equal(custom.instanceId, 'work');
  assert.equal(custom.driver, 'opencode');
  assert.equal(custom.displayName, 'Work OpenCode');
  const customSnapshot = await custom.catalog({ directory: '/other' });
  assert.equal(customSnapshot.instanceId, 'work');
  assert.equal(customSnapshot.models[0].instanceId, 'work');
});

test('openThread creates a session with mapped permissions and startTurn selects, applies permissions, prompts and returns messageId', async () => {
  const client = makeClient();
  const provider = new OpenCodeProvider({ client });
  const opened = await provider.openThread({
    threadId: 'chat-1',
    nativeThreadId: null,
    directory: '/w',
    selection,
    permission: 'auto-accept-edits',
  });
  assert.equal(opened.nativeThreadId, 'ses_1');
  assert.deepEqual(client.calls.create[0], ['/w', selection, opencodePermissionRules('auto-accept-edits')]);
  assert.deepEqual(client.calls.create[0][2], opencodePermissionRules('auto-accept-edits'));

  const admitted = await provider.startTurn({
    threadId: 'chat-1',
    nativeThreadId: 'ses_1',
    directory: '/w',
    selection,
    permission: 'supervised',
    message: { id: 'u1', text: 'hello', files: [] },
  });
  assert.deepEqual(admitted, { messageId: 'msg_1' });
  assert.deepEqual(client.calls.active, ['ses_1']);
  assert.deepEqual(client.calls.select[0], ['ses_1', selection]);
  assert.deepEqual(client.calls.setPermissions[0], ['ses_1', opencodePermissionRules('supervised')]);
  assert.deepEqual(client.calls.prompt[0], ['ses_1', { text: 'hello' }]);

  const mcpServer = { name: 'golem', directory: '/w', url: 'http://127.0.0.1/mcp', headers: { a: 'b' } };
  const files = [{ name: 'a.png', mime: 'image/png', data: 'abc' }];
  const second = await provider.startTurn({
    threadId: 'chat-1',
    nativeThreadId: 'ses_1',
    directory: '/w',
    selection,
    permission: 'full-access',
    message: { id: 'u2', text: 'again', files },
    mcpServer,
  });
  assert.deepEqual(second, { messageId: 'msg_1' });
  assert.deepEqual(client.calls.setPermissions[1], ['ses_1', opencodePermissionRules('full-access')]);
  assert.deepEqual(client.calls.ensureMcpServer[0], [mcpServer]);
  assert.deepEqual(client.calls.prompt[1], ['ses_1', { text: 'again', files }]);

  const existing = await provider.openThread({
    threadId: 'chat-2',
    nativeThreadId: 'ses_existing',
    directory: '/w',
    selection,
    permission: 'supervised',
  });
  assert.deepEqual(existing, { nativeThreadId: 'ses_existing' });
  assert.equal(client.calls.create.length, 1);
});

test('native OpenCode selection payloads exclude neutral provider metadata and preserve variant', async () => {
  const neutral = { instanceId: 'opencode', driver: 'opencode', providerID: 'openai', id: 'm', variant: 'high' };
  const expected = { providerID: 'openai', id: 'm', variant: 'high' };
  const client = makeClient();
  const provider = new OpenCodeProvider({ client });

  await provider.openThread({
    threadId: 'chat-neutral',
    nativeThreadId: null,
    directory: '/w',
    selection: neutral,
    permission: 'supervised',
  });
  assert.deepEqual(client.calls.create[0][1], expected);
  assert.equal(Object.hasOwn(client.calls.create[0][1], 'instanceId'), false);
  assert.equal(Object.hasOwn(client.calls.create[0][1], 'driver'), false);

  await provider.startTurn({
    threadId: 'chat-neutral',
    nativeThreadId: 'ses_1',
    directory: '/w',
    selection: neutral,
    permission: 'supervised',
    message: { id: 'u1', text: 'hello', files: [] },
  });
  assert.deepEqual(client.calls.select[0], ['ses_1', expected]);
  assert.equal(Object.hasOwn(client.calls.select[0][1], 'instanceId'), false);
  assert.equal(Object.hasOwn(client.calls.select[0][1], 'driver'), false);

  await provider.compact({
    threadId: 'chat-neutral',
    nativeThreadId: 'ses_1',
    inputId: 'msg_in',
    selection: neutral,
  });
  assert.deepEqual(client.calls.select[1], ['ses_1', expected]);

  await provider.generateText({ directory: '/w', selection: neutral, prompt: 'summarize' });
  assert.deepEqual(client.calls.generateText[0], [{ directory: '/w', model: expected, prompt: 'summarize' }]);
  assert.equal(Object.hasOwn(client.calls.generateText[0][0].model, 'instanceId'), false);
  assert.equal(Object.hasOwn(client.calls.generateText[0][0].model, 'driver'), false);

  await provider.openThread({
    threadId: 'chat-no-variant',
    nativeThreadId: null,
    directory: '/w',
    selection: { instanceId: 'opencode', driver: 'opencode', providerID: 'openai', id: 'm' },
    permission: 'supervised',
  });
  assert.deepEqual(client.calls.create[1][1], { providerID: 'openai', id: 'm' });
  assert.equal(Object.hasOwn(client.calls.create[1][1], 'variant'), false);
});

test('startTurn maps busy and missing sessions to neutral errors', async () => {
  const busy = makeClient({ active: async () => true });
  const busyProvider = new OpenCodeProvider({ client: busy });
  await assert.rejects(
    busyProvider.startTurn({
      threadId: 'chat-1',
      nativeThreadId: 'ses_1',
      directory: '/w',
      selection,
      permission: 'supervised',
      message: { id: 'u1', text: 'hello', files: [] },
    }),
    (error) => {
      assert.equal(error.code, 'provider.thread_busy');
      assert.match(error.message, /still running/i);
      return true;
    },
  );
  assert.equal(busy.calls.prompt.length, 0);

  const missingSelect = makeClient({
    async select(...args) {
      this.calls.select.push(args);
      throw Object.assign(new Error('OpenCode returned HTTP 404.'), { status: 404 });
    },
  });
  const selectProvider = new OpenCodeProvider({ client: missingSelect });
  await assert.rejects(
    selectProvider.startTurn({
      threadId: 'chat-1',
      nativeThreadId: 'ses_1',
      directory: '/w',
      selection,
      permission: 'supervised',
      message: { id: 'u1', text: 'hello', files: [] },
    }),
    (error) => {
      assert.equal(error.code, 'provider.not_found');
      return true;
    },
  );

  const missingPermissions = makeClient({
    async setPermissions(...args) {
      this.calls.setPermissions.push(args);
      throw Object.assign(new Error('OpenCode returned HTTP 404.'), { status: 404 });
    },
  });
  const permissionsProvider = new OpenCodeProvider({ client: missingPermissions });
  await assert.rejects(
    permissionsProvider.startTurn({
      threadId: 'chat-1',
      nativeThreadId: 'ses_1',
      directory: '/w',
      selection,
      permission: 'supervised',
      message: { id: 'u1', text: 'hello', files: [] },
    }),
    (error) => error.code === 'provider.not_found',
  );

  const otherError = makeClient({
    async select() {
      throw Object.assign(new Error('server error'), { status: 500 });
    },
  });
  const otherProvider = new OpenCodeProvider({ client: otherError });
  await assert.rejects(
    otherProvider.startTurn({
      threadId: 'chat-1',
      nativeThreadId: 'ses_1',
      directory: '/w',
      selection,
      permission: 'supervised',
      message: { id: 'u1', text: 'hello', files: [] },
    }),
    /server error/,
  );
});

test('connectEvents translates raw events with threadId and adopts child sessions', async () => {
  const client = makeClient({
    async session(id) {
      this.calls.session.push(id);
      if (id === 'child-1') return { parentID: 'ses_1' };
      if (id === 'ghost') return { parentID: 'ses_1' };
      if (id === 'grandchild') return { parentID: 'ghost' };
      if (id === 'foreign') return { parentID: 'elsewhere' };
      if (id === 'orphan') return {};
      throw Object.assign(new Error('OpenCode returned HTTP 404.'), { status: 404 });
    },
  });
  const provider = new OpenCodeProvider({ client });
  await provider.openThread({
    threadId: 'chat-1',
    nativeThreadId: 'ses_1',
    directory: '/w',
    selection,
    permission: 'supervised',
  });
  const events = [];
  const lost = [];
  const stream = await provider.connectEvents({
    onEvent: (event) => events.push(event),
    onLost: (error) => lost.push(error),
  });

  client.emit({
    type: 'session.text.delta',
    id: 'raw-1',
    data: { sessionID: 'ses_1', assistantMessageID: 'a', ordinal: 0, delta: 'hi' },
  });
  assert.deepEqual(events[0], { id: 'raw-1', type: 'text.delta', threadId: 'chat-1', textId: 'a:0', delta: 'hi' });

  // Child session created without parentID on the event resolves through client.session.
  client.emit({ type: 'session.created', id: 'sc-1', data: { sessionID: 'child-1' } });
  client.emit({
    type: 'session.tool.input.started',
    id: 'tool-1',
    data: { sessionID: 'child-1', id: 'call_1', name: 'read' },
  });
  client.emit({
    type: 'session.tool.called',
    id: 'tool-2',
    data: { sessionID: 'child-1', id: 'call_1', input: { path: 'a.js' } },
  });

  // Child session created with parentID adopts immediately without a session lookup.
  client.emit({ type: 'session.created', id: 'sc-2', data: { sessionID: 'child-2', parentID: 'ses_1' } });
  client.emit({
    type: 'session.tool.input.started',
    id: 'tool-3',
    data: { sessionID: 'child-2', id: 'call_2', name: 'grep' },
  });

  // Grandchild resolves through a chain of parent lookups.
  client.emit({
    type: 'session.tool.input.started',
    id: 'grand-1',
    data: { sessionID: 'grandchild', id: 'call_3', name: 'bash' },
  });
  // Foreign and orphan sessions are dropped.
  client.emit({
    type: 'session.tool.input.started',
    id: 'foreign-1',
    data: { sessionID: 'foreign', id: 'call_4', name: 'bash' },
  });
  client.emit({
    type: 'session.tool.input.started',
    id: 'orphan-1',
    data: { sessionID: 'orphan', id: 'call_5', name: 'bash' },
  });
  await tick();
  await tick();

  const byId = new Map(events.map((event) => [event.id, event]));
  assert.equal(byId.get('raw-1').threadId, 'chat-1');
  assert.equal(byId.get('tool-1').threadId, 'chat-1');
  assert.equal(byId.get('tool-1').toolId, 'tool:child-1:call_1');
  assert.equal(byId.get('tool-1').name, 'read');
  assert.deepEqual(byId.get('tool-2').input, { path: 'a.js' });
  assert.equal(byId.get('tool-2').toolId, 'tool:child-1:call_1');
  assert.equal(byId.get('tool-3').threadId, 'chat-1');
  assert.equal(byId.get('tool-3').toolId, 'tool:child-2:call_2');
  assert.equal(byId.get('grand-1').threadId, 'chat-1');
  assert.equal(byId.get('grand-1').toolId, 'tool:grandchild:call_3');
  assert.equal(byId.has('foreign-1'), false);
  assert.equal(byId.has('orphan-1'), false);
  assert.equal(client.calls.session.includes('child-2'), false);
  assert.equal(client.calls.session.includes('child-1'), true);
  assert.equal(client.calls.session.filter((id) => id === 'ghost').length, 1);
  assert.equal(client.calls.session.filter((id) => id === 'grandchild').length, 1);

  // Foreign lookups are cached and foreign events remain dropped.
  client.emit({
    type: 'session.tool.input.started',
    id: 'foreign-2',
    data: { sessionID: 'foreign', id: 'call_6', name: 'bash' },
  });
  await tick();
  assert.equal(
    events.some((event) => event.id === 'foreign-2'),
    false,
  );
  assert.equal(client.calls.session.filter((id) => id === 'foreign').length, 1);

  client.lose(new Error('lost'));
  assert.equal(lost.length, 1);
  assert.equal(lost[0].message, 'lost');

  stream.close();
  assert.equal(client.calls.streamClose.length, 1);
});

test('child session root-only events are ignored while child tools, permissions and forms surface', async () => {
  const client = makeClient({
    async session(id) {
      this.calls.session.push(id);
      if (id === 'child-1') return { parentID: 'ses_1' };
      return null;
    },
  });
  const provider = new OpenCodeProvider({ client });
  await provider.openThread({
    threadId: 'chat-1',
    nativeThreadId: 'ses_1',
    directory: '/w',
    selection,
    permission: 'supervised',
  });
  const events = [];
  await provider.connectEvents({ onEvent: (event) => events.push(event) });

  client.emit({ type: 'session.created', id: 'sc-child', data: { sessionID: 'child-1' } });
  client.emit({
    type: 'session.text.delta',
    id: 'child-text',
    data: { sessionID: 'child-1', assistantMessageID: 'c', ordinal: 0, delta: 'leak' },
  });
  client.emit({
    type: 'session.text.ended',
    id: 'child-text-end',
    data: { sessionID: 'child-1', assistantMessageID: 'c', ordinal: 0, text: 'leak' },
  });
  client.emit({
    type: 'session.reasoning.delta',
    id: 'child-reasoning',
    data: { sessionID: 'child-1', assistantMessageID: 'cr', ordinal: 0, delta: 'leak' },
  });
  client.emit({ type: 'session.execution.succeeded', id: 'child-done', data: { sessionID: 'child-1' } });
  client.emit({
    type: 'session.execution.failed',
    id: 'child-failed',
    data: { sessionID: 'child-1', error: { message: 'child failed' } },
  });
  client.emit({ type: 'session.execution.interrupted', id: 'child-stopped', data: { sessionID: 'child-1' } });
  client.emit({ type: 'session.inbox.delivered', id: 'child-steer', data: { sessionID: 'child-1', inboxID: 's1' } });
  client.emit({
    type: 'session.compaction.started',
    id: 'child-compact',
    data: { sessionID: 'child-1', reason: 'auto' },
  });
  client.emit({
    type: 'session.tool.input.started',
    id: 'child-tool',
    data: { sessionID: 'child-1', id: 'call_1', name: 'read' },
  });
  client.emit({
    type: 'permission.asked',
    id: 'child-permission',
    data: { sessionID: 'child-1', id: 'perm_1', action: 'shell', resources: ['ls'], save: [] },
  });
  client.emit({
    type: 'form.created',
    id: 'child-form',
    data: {
      form: {
        id: 'form_1',
        sessionID: 'child-1',
        title: 'Child question',
        fields: [{ key: 'q', type: 'string', title: 'Q', options: [] }],
      },
    },
  });
  client.emit({
    type: 'session.text.delta',
    id: 'root-text',
    data: { sessionID: 'ses_1', assistantMessageID: 'r', ordinal: 0, delta: 'root' },
  });
  client.emit({ type: 'session.execution.succeeded', id: 'root-done', data: { sessionID: 'ses_1' } });
  await tick();
  await tick();

  assert.deepEqual(
    events.map((event) => event.id),
    ['root-text', 'root-done', 'child-tool', 'child-permission', 'child-form'],
  );
  const byId = new Map(events.map((event) => [event.id, event]));
  assert.equal(byId.get('root-done').type, 'turn.completed');
  assert.equal(byId.get('root-done').status, 'completed');
  assert.equal(byId.get('child-tool').threadId, 'chat-1');
  assert.equal(byId.get('child-tool').toolId, 'tool:child-1:call_1');
  assert.equal(byId.get('child-permission').type, 'permission.requested');
  assert.equal(byId.get('child-permission').threadId, 'chat-1');
  assert.equal(byId.get('child-form').type, 'question.requested');
  assert.equal(byId.get('child-form').request.id, 'form_1');
  assert.equal(byId.get('child-form').threadId, 'chat-1');
});

test('session.created parent adoption does not override explicit thread mappings', async () => {
  const client = makeClient();
  const provider = new OpenCodeProvider({ client });
  await provider.openThread({
    threadId: 'chat-parent',
    nativeThreadId: 'ses_parent',
    directory: '/w',
    selection,
    permission: 'supervised',
  });
  await provider.openThread({
    threadId: 'chat-fork',
    nativeThreadId: 'ses_fork',
    directory: '/w',
    selection,
    permission: 'supervised',
  });
  const events = [];
  await provider.connectEvents({ onEvent: (event) => events.push(event) });

  client.emit({ type: 'session.created', id: 'sc-fork', data: { sessionID: 'ses_fork', parentID: 'ses_parent' } });
  client.emit({
    type: 'session.text.delta',
    id: 'fork-text',
    data: { sessionID: 'ses_fork', assistantMessageID: 'f', ordinal: 0, delta: 'fork' },
  });
  client.emit({
    type: 'session.text.delta',
    id: 'parent-text',
    data: { sessionID: 'ses_parent', assistantMessageID: 'p', ordinal: 0, delta: 'parent' },
  });

  // Re-registering the explicit mapping must not delete the parent thread's reverse mapping.
  await provider.openThread({
    threadId: 'chat-fork',
    nativeThreadId: 'ses_fork',
    directory: '/w',
    selection,
    permission: 'supervised',
  });
  client.emit({ type: 'session.created', id: 'sc-child', data: { sessionID: 'child-parent', parentID: 'ses_parent' } });
  client.emit({
    type: 'session.text.delta',
    id: 'child-text',
    data: { sessionID: 'child-parent', assistantMessageID: 'c', ordinal: 0, delta: 'leak' },
  });
  client.emit({ type: 'session.execution.succeeded', id: 'child-done', data: { sessionID: 'child-parent' } });
  client.emit({
    type: 'session.tool.input.started',
    id: 'child-tool',
    data: { sessionID: 'child-parent', id: 'call_1', name: 'read' },
  });
  client.emit({
    type: 'session.text.delta',
    id: 'fork-text-2',
    data: { sessionID: 'ses_fork', assistantMessageID: 'f2', ordinal: 0, delta: 'still fork' },
  });

  const byId = new Map(events.map((event) => [event.id, event]));
  assert.equal(byId.get('fork-text').threadId, 'chat-fork');
  assert.equal(byId.get('parent-text').threadId, 'chat-parent');
  assert.equal(byId.get('fork-text-2').threadId, 'chat-fork');
  assert.equal(byId.has('child-text'), false);
  assert.equal(byId.has('child-done'), false);
  assert.equal(byId.get('child-tool').threadId, 'chat-parent');
  assert.equal(byId.get('child-tool').toolId, 'tool:child-parent:call_1');
});

test('unsupported forms are declined natively while supported forms are surfaced', async () => {
  const client = makeClient();
  const provider = new OpenCodeProvider({ client });
  await provider.openThread({
    threadId: 'chat-1',
    nativeThreadId: 'ses_1',
    directory: '/w',
    selection,
    permission: 'supervised',
  });
  const events = [];
  await provider.connectEvents({ onEvent: (event) => events.push(event) });

  const unsupportedForm = {
    id: 'form_1',
    sessionID: 'ses_1',
    title: 'Unsupported',
    fields: [{ key: 'link', type: 'external', title: 'Link' }],
  };
  client.emit({ type: 'form.created', id: 'e1', data: { form: unsupportedForm } });
  await tick();
  assert.deepEqual(client.calls.reply[0], ['ses_1', 'form', 'form_1', null]);
  const unsupported = events.find((event) => event.id === 'e1');
  assert.equal(unsupported.type, 'question.requested');
  assert.deepEqual(unsupported.request.questions, []);
  assert.match(unsupported.request.error, /link to open/);

  const supportedForm = {
    id: 'form_2',
    sessionID: 'ses_1',
    title: 'Supported',
    fields: [
      {
        key: 'q0',
        type: 'string',
        title: 'Color',
        custom: true,
        options: [{ label: 'Red', description: 'Red', value: 'Red' }],
      },
    ],
  };
  client.emit({ type: 'form.created', id: 'e2', data: { form: supportedForm } });
  const supported = events.find((event) => event.id === 'e2');
  assert.equal(supported.type, 'question.requested');
  assert.equal(supported.request.id, 'form_2');
  assert.equal(supported.request.title, 'Supported');
  assert.deepEqual(supported.request.questions, mapOpenCodeForm(supportedForm).questions);
  assert.equal(supported.request.error, undefined);
  assert.equal(client.calls.reply.length, 1);

  client.emit({
    type: 'permission.asked',
    id: 'e3',
    data: { sessionID: 'ses_1', id: 'perm_1', action: 'shell', resources: ['ls'], save: [] },
  });
  const permission = events.find((event) => event.id === 'e3');
  assert.deepEqual(permission.request, { id: 'perm_1', name: 'shell', resources: ['ls'], save: [] });
  assert.equal(permission.threadId, 'chat-1');
});

test('isThreadActive and stop delegate to the low-level client and close closes it', async () => {
  const client = makeClient();
  const provider = new OpenCodeProvider({ client });
  assert.equal(await provider.isThreadActive({ threadId: 'chat-1', nativeThreadId: 'ses_1' }), false);
  assert.deepEqual(client.calls.active, ['ses_1']);
  await provider.stop({ threadId: 'chat-1', nativeThreadId: 'ses_1' });
  assert.deepEqual(client.calls.stop, [['ses_1']]);
  provider.close();
  assert.equal(client.calls.close.length, 1);

  const activeClient = makeClient({ active: async () => true });
  const activeProvider = new OpenCodeProvider({ client: activeClient });
  assert.equal(await activeProvider.isThreadActive({ nativeThreadId: 'ses_2' }), true);
});

test('steer and cancelSteer delegate with steerId as inbox id', async () => {
  const client = makeClient();
  const provider = new OpenCodeProvider({ client });
  await provider.openThread({
    threadId: 'chat-1',
    nativeThreadId: 'ses_1',
    directory: '/w',
    selection,
    permission: 'supervised',
  });

  await provider.steer({
    threadId: 'chat-1',
    nativeThreadId: 'ses_1',
    steerId: 'steer-1',
    message: { text: 'more' },
  });
  assert.deepEqual(client.calls.steer, [['ses_1', 'steer-1', { text: 'more' }]]);

  await provider.cancelSteer({ threadId: 'chat-1', nativeThreadId: 'ses_1', steerId: 'steer-1' });
  assert.deepEqual(client.calls.cancelInbox, [['ses_1', 'steer-1']]);

  const files = [{ name: 'a.png', mime: 'image/png', data: 'abc' }];
  await provider.steer({
    threadId: 'chat-1',
    nativeThreadId: 'ses_1',
    steerId: 'steer-2',
    message: { text: 'with file', files },
  });
  assert.deepEqual(client.calls.steer[1], ['ses_1', 'steer-2', { text: 'with file', files }]);
});

test('respond translates permission decisions and normalized question answers, including dismiss', async () => {
  const client = makeClient();
  const provider = new OpenCodeProvider({ client });
  await provider.openThread({
    threadId: 'chat-1',
    nativeThreadId: 'ses_1',
    directory: '/w',
    selection,
    permission: 'supervised',
  });
  await provider.connectEvents({ onEvent: () => {} });

  const form = (id) => ({
    id,
    sessionID: 'ses_1',
    title: 'Color',
    fields: [{ key: 'q0', type: 'string', title: 'Color', options: [] }],
  });
  client.emit({ type: 'form.created', id: 'e1', data: { form: form('f1') } });
  await provider.respond({
    threadId: 'chat-1',
    nativeThreadId: 'ses_1',
    requestId: 'f1',
    answers: { q0: 'Blue' },
  });
  assert.deepEqual(client.calls.reply, [['ses_1', 'form', 'f1', { q0: 'Blue' }]]);
  await provider.respond({
    threadId: 'chat-1',
    nativeThreadId: 'ses_1',
    requestId: 'f1',
    answers: { q0: 'Green' },
  });
  assert.equal(client.calls.reply.length, 1);

  client.emit({ type: 'form.created', id: 'e2', data: { form: form('f2') } });
  await provider.respond({
    threadId: 'chat-1',
    nativeThreadId: 'ses_1',
    requestId: 'f2',
    answers: null,
  });
  assert.deepEqual(client.calls.reply.at(-1), ['ses_1', 'form', 'f2', null]);

  for (const [index, decision] of ['once', 'always', 'reject'].entries()) {
    const id = `p${index + 1}`;
    client.emit({
      type: 'permission.asked',
      id: `pe${index + 1}`,
      data: { sessionID: 'ses_1', id, action: 'shell', resources: ['ls'], save: [] },
    });
    await provider.respond({
      threadId: 'chat-1',
      nativeThreadId: 'ses_1',
      requestId: id,
      decision,
    });
    assert.deepEqual(client.calls.reply.at(-1), ['ses_1', 'permission', id, decision]);
  }
});

test('respond retains pending request on transient reply failure and clears it on 404', async () => {
  const replies = [];
  const client = makeClient({
    async reply(...args) {
      replies.push(args);
      if (replies.length === 1) throw new Error('network down');
    },
  });
  const provider = new OpenCodeProvider({ client });
  await provider.openThread({
    threadId: 'chat-1',
    nativeThreadId: 'ses_1',
    directory: '/w',
    selection,
    permission: 'supervised',
  });
  await provider.connectEvents({ onEvent: () => {} });
  client.emit({
    type: 'permission.asked',
    id: 'pe1',
    data: { sessionID: 'ses_1', id: 'p1', action: 'shell', resources: ['ls'], save: [] },
  });

  await assert.rejects(
    provider.respond({ threadId: 'chat-1', nativeThreadId: 'ses_1', requestId: 'p1', decision: 'once' }),
    /network down/,
  );
  await provider.respond({ threadId: 'chat-1', nativeThreadId: 'ses_1', requestId: 'p1', decision: 'once' });
  assert.deepEqual(replies, [
    ['ses_1', 'permission', 'p1', 'once'],
    ['ses_1', 'permission', 'p1', 'once'],
  ]);
  await provider.respond({ threadId: 'chat-1', nativeThreadId: 'ses_1', requestId: 'p1', decision: 'once' });
  assert.equal(replies.length, 2);

  const goneReplies = [];
  const missing = Object.assign(new Error('missing'), { status: 404 });
  const goneClient = makeClient({
    async reply(...args) {
      goneReplies.push(args);
      throw missing;
    },
  });
  const goneProvider = new OpenCodeProvider({ client: goneClient });
  await goneProvider.openThread({
    threadId: 'chat-1',
    nativeThreadId: 'ses_1',
    directory: '/w',
    selection,
    permission: 'supervised',
  });
  await goneProvider.connectEvents({ onEvent: () => {} });
  goneClient.emit({
    type: 'permission.asked',
    id: 'pe2',
    data: { sessionID: 'ses_1', id: 'p2', action: 'shell', resources: ['ls'], save: [] },
  });
  await assert.rejects(
    goneProvider.respond({ threadId: 'chat-1', nativeThreadId: 'ses_1', requestId: 'p2', decision: 'once' }),
    (error) => error.code === 'provider.not_found',
  );
  await goneProvider.respond({ threadId: 'chat-1', nativeThreadId: 'ses_1', requestId: 'p2', decision: 'once' });
  assert.equal(goneReplies.length, 1);
});

test('compact rejects active threads and selects the model before compacting', async () => {
  const activeClient = makeClient({ active: async () => true });
  const activeProvider = new OpenCodeProvider({ client: activeClient });
  await activeProvider.openThread({
    threadId: 'chat-1',
    nativeThreadId: 'ses_1',
    directory: '/w',
    selection,
    permission: 'supervised',
  });
  await assert.rejects(
    activeProvider.compact({
      threadId: 'chat-1',
      nativeThreadId: 'ses_1',
      inputId: 'msg_in',
      selection,
    }),
    (error) => {
      assert.equal(error.code, 'provider.thread_busy');
      return true;
    },
  );
  assert.equal(activeClient.calls.select.length, 0);
  assert.equal(activeClient.calls.compact.length, 0);

  const order = [];
  const client = makeClient({
    async select(...args) {
      this.calls.select.push(args);
      order.push('select');
    },
    async compact(...args) {
      this.calls.compact.push(args);
      order.push('compact');
    },
  });
  const provider = new OpenCodeProvider({ client });
  await provider.openThread({
    threadId: 'chat-1',
    nativeThreadId: 'ses_1',
    directory: '/w',
    selection,
    permission: 'supervised',
  });
  await provider.compact({
    threadId: 'chat-1',
    nativeThreadId: 'ses_1',
    inputId: 'msg_in',
    selection,
  });
  assert.deepEqual(client.calls.active, ['ses_1']);
  assert.deepEqual(client.calls.select, [['ses_1', selection]]);
  assert.deepEqual(client.calls.compact, [['ses_1', 'msg_in']]);
  assert.deepEqual(order, ['select', 'compact']);
});

test('forkThread registers the forked thread mapping and removeThread unregisters it', async () => {
  const client = makeClient();
  const provider = new OpenCodeProvider({ client });
  await provider.openThread({
    threadId: 'chat-1',
    nativeThreadId: 'ses_1',
    directory: '/w',
    selection,
    permission: 'supervised',
  });
  const events = [];
  await provider.connectEvents({ onEvent: (event) => events.push(event) });

  const forked = await provider.forkThread({
    sourceThreadId: 'chat-1',
    sourceNativeThreadId: 'ses_1',
    before: 'msg_1',
    targetThreadId: 'chat-fork',
    directory: '/w',
    selection,
    permission: 'supervised',
  });
  assert.deepEqual(forked, { nativeThreadId: 'ses_fork' });
  assert.deepEqual(client.calls.fork, [['ses_1', { before: 'msg_1' }]]);
  assert.equal(provider.threadToNative.get('chat-fork'), 'ses_fork');

  client.emit({
    type: 'session.text.delta',
    id: 'fork-1',
    data: { sessionID: 'ses_fork', assistantMessageID: 'a', ordinal: 0, delta: 'forked' },
  });
  assert.equal(events.at(-1).threadId, 'chat-fork');

  await provider.removeThread({ threadId: 'chat-fork', nativeThreadId: 'ses_fork' });
  assert.deepEqual(client.calls.remove, [['ses_fork']]);
  assert.equal(provider.threadToNative.has('chat-fork'), false);
  assert.equal(provider.nativeToThread.has('ses_fork'), false);

  client.emit({
    type: 'session.text.delta',
    id: 'fork-2',
    data: { sessionID: 'ses_fork', assistantMessageID: 'a', ordinal: 0, delta: 'after remove' },
  });
  await tick();
  await tick();
  assert.equal(
    events.some((event) => event.id === 'fork-2'),
    false,
  );

  const missing = makeClient({
    async remove(...args) {
      this.calls.remove.push(args);
      throw Object.assign(new Error('OpenCode returned HTTP 404.'), { status: 404 });
    },
  });
  const missingProvider = new OpenCodeProvider({ client: missing });
  await missingProvider.removeThread({ threadId: 'chat-missing', nativeThreadId: 'ses_missing' });
  assert.deepEqual(missing.calls.remove, [['ses_missing']]);
  assert.equal(missingProvider.threadToNative.has('chat-missing'), false);
});

test('generateText forwards selection and timeout; MCP and background compaction settings delegate', async () => {
  const client = makeClient();
  const provider = new OpenCodeProvider({ client });
  const generated = await provider.generateText({
    directory: '/w',
    selection,
    prompt: 'summarize',
    timeoutMs: 1234,
  });
  assert.equal(generated, 'generated');
  assert.deepEqual(client.calls.generateText[0], [
    { directory: '/w', model: selection, prompt: 'summarize', timeoutMs: 1234 },
  ]);

  await provider.removeMcpServer({ name: 'golem', directory: '/w' });
  assert.deepEqual(client.calls.removeMcpServer[0], [{ name: 'golem', directory: '/w' }]);

  provider.configureBackgroundCompaction(false);
  assert.deepEqual(client.calls.configureBackgroundCompaction, [false]);
});

test('missing or foreign thread operations fail with neutral codes', async () => {
  const client = makeClient();
  const provider = new OpenCodeProvider({ client });
  await provider.openThread({
    threadId: 'chat-1',
    nativeThreadId: 'ses_1',
    directory: '/w',
    selection,
    permission: 'supervised',
  });

  await assert.rejects(
    provider.steer({
      threadId: 'ghost',
      nativeThreadId: 'ses_1',
      steerId: 'steer-1',
      message: { text: 'more' },
    }),
    (error) => error.code === 'provider.not_found',
  );
  await assert.rejects(
    provider.steer({
      threadId: 'chat-1',
      nativeThreadId: 'ses_other',
      steerId: 'steer-1',
      message: { text: 'more' },
    }),
    (error) => error.code === 'provider.not_found',
  );
  await assert.rejects(
    provider.cancelSteer({ threadId: 'chat-1', nativeThreadId: 'ses_other', steerId: 'steer-1' }),
    (error) => error.code === 'provider.not_found',
  );
  await assert.rejects(
    provider.forkThread({
      sourceThreadId: 'ghost',
      sourceNativeThreadId: 'ses_1',
      before: null,
      targetThreadId: 'chat-fork',
      directory: '/w',
      selection,
      permission: 'supervised',
    }),
    (error) => error.code === 'provider.not_found',
  );
  await assert.rejects(
    provider.compact({ threadId: 'ghost', inputId: 'msg_in', selection }),
    (error) => error.code === 'provider.not_found',
  );
  await assert.rejects(
    provider.removeThread({ threadId: 'chat-1', nativeThreadId: 'ses_other' }),
    (error) => error.code === 'provider.not_found',
  );
  assert.equal(client.calls.steer.length, 0);
  assert.equal(client.calls.cancelInbox.length, 0);
  assert.equal(client.calls.fork.length, 0);
  assert.equal(client.calls.remove.length, 0);

  await provider.respond({
    threadId: 'chat-1',
    nativeThreadId: 'ses_1',
    requestId: 'missing',
    decision: 'once',
  });
  assert.equal(client.calls.reply.length, 0);

  const missingClient = makeClient({
    async steer(...args) {
      this.calls.steer.push(args);
      throw Object.assign(new Error('OpenCode returned HTTP 404.'), { status: 404 });
    },
  });
  const missingProvider = new OpenCodeProvider({ client: missingClient });
  await missingProvider.openThread({
    threadId: 'chat-2',
    nativeThreadId: 'ses_2',
    directory: '/w',
    selection,
    permission: 'supervised',
  });
  await assert.rejects(
    missingProvider.steer({
      threadId: 'chat-2',
      nativeThreadId: 'ses_2',
      steerId: 'steer-1',
      message: { text: 'more' },
    }),
    (error) => error.code === 'provider.not_found',
  );
});
