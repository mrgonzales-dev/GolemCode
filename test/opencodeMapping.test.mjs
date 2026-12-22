import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  mapOpenCodeAnswers,
  mapOpenCodeEvent,
  mapOpenCodeForm,
  opencodeCapabilities,
  opencodeModels,
  opencodePermissionRules,
} from '../src/engine/providers/opencode/mapping.mjs';

const field = (overrides = {}) => ({
  key: 'q0',
  type: 'string',
  title: 'Color preference',
  description: 'Which color do you prefer?',
  options: [
    { label: 'Red', description: 'Choose red', value: 'Red' },
    { label: 'Blue', description: 'Choose blue', value: 'Blue' },
  ],
  ...overrides,
});

test('mapOpenCodeForm maps supported string and multiselect fields with T3 defaults', () => {
  const result = mapOpenCodeForm({
    fields: [
      field({ custom: true, required: true }),
      field({
        key: 'q1',
        type: 'multiselect',
        title: '',
        description: '',
        options: [{ value: 'A', label: '' }, { label: 'B' }],
        minItems: 2,
        required: true,
      }),
    ],
  });
  assert.deepEqual(result, {
    questions: [
      {
        id: 'q0',
        header: 'Color preference',
        question: 'Which color do you prefer?',
        options: [
          { label: 'Red', description: 'Choose red', value: 'Red' },
          { label: 'Blue', description: 'Choose blue', value: 'Blue' },
        ],
        multiSelect: false,
        allowCustomAnswer: true,
        required: true,
      },
      {
        id: 'q1',
        header: 'Question 2',
        question: 'Question 2',
        options: [
          { label: 'A', description: 'A', value: 'A' },
          { label: 'B', description: 'B' },
        ],
        multiSelect: true,
        allowCustomAnswer: false,
        required: true,
        minSelections: 2,
      },
    ],
  });
});

test('mapOpenCodeForm rejects unsupported OpenCode form field kinds', () => {
  for (const [overrides, reason] of [
    [{ type: 'external' }, 'a link to open'],
    [{ type: 'number' }, 'a number value'],
    [{ type: 'boolean' }, 'a boolean value'],
    [{ hidden: true }, 'a hidden field'],
    [{ when: [{ key: 'other' }] }, 'a field that depends on another'],
  ]) {
    assert.deepEqual(mapOpenCodeForm({ fields: [field(overrides)] }), { unsupported: reason });
  }
  assert.deepEqual(mapOpenCodeForm({ fields: [] }), { questions: [] });
});

test('mapOpenCodeAnswers serializes strings, arrays and explicit empty optional multiselects', () => {
  const form = {
    fields: [
      field({ key: 'single' }),
      field({
        key: 'multi',
        type: 'multiselect',
        options: [
          { value: 'A', label: 'A' },
          { value: 'B', label: 'B' },
        ],
      }),
      field({ key: 'optionalMulti', type: 'multiselect', options: [{ value: 'A', label: 'A' }] }),
      field({ key: 'free', options: [], custom: true }),
      field({ key: 'skipped' }),
    ],
  };
  assert.deepEqual(
    mapOpenCodeAnswers(form, { single: 'Blue', multi: ['A', 'B'], optionalMulti: [], free: 'custom', skipped: '' }),
    { single: 'Blue', multi: ['A', 'B'], optionalMulti: [], free: 'custom' },
  );
  assert.deepEqual(mapOpenCodeAnswers(form, {}), {});
});

test('opencodePermissionRules maps levels and legacy values to the existing rulesets', () => {
  assert.deepEqual(opencodePermissionRules('supervised'), [
    { action: 'shell', resource: '*', effect: 'ask' },
    { action: 'edit', resource: '*', effect: 'ask' },
    { action: 'external_directory', resource: '*', effect: 'ask' },
  ]);
  assert.deepEqual(opencodePermissionRules('auto-accept-edits'), [
    { action: 'shell', resource: '*', effect: 'ask' },
    { action: 'edit', resource: '*', effect: 'allow' },
    { action: 'external_directory', resource: '*', effect: 'ask' },
  ]);
  const fullAccess = [
    { action: '*', resource: '*', effect: 'allow' },
    { action: 'question', resource: '*', effect: 'deny' },
  ];
  assert.deepEqual(opencodePermissionRules('full-access'), fullAccess);
  assert.deepEqual(opencodePermissionRules('auto'), fullAccess);
  assert.deepEqual(opencodePermissionRules('ask'), opencodePermissionRules('supervised'));
  assert.deepEqual(opencodePermissionRules('autonomous'), fullAccess);
  assert.deepEqual(opencodePermissionRules('bogus'), fullAccess);
  assert.deepEqual(opencodePermissionRules(undefined), fullAccess);
});

test('opencodeCapabilities derives background compaction from the version and forks before turns', () => {
  for (const version of ['2.6.4', 'opencode 2.3.1', 'v2.4.0']) {
    const capabilities = opencodeCapabilities(version);
    assert.equal(capabilities.backgroundCompaction, true, version);
    assert.equal(capabilities.forkBeforeTurn, true, version);
    assert.equal(capabilities.steering, true);
    assert.equal(capabilities.cancelSteer, true);
    assert.equal(capabilities.questions, true);
    assert.deepEqual(capabilities.permissions, ['supervised', 'auto-accept-edits', 'full-access']);
    assert.equal(capabilities.manualCompaction, true);
    assert.equal(capabilities.automaticCompaction, true);
    assert.equal(capabilities.fork, true);
    assert.equal(capabilities.textGeneration, true);
    assert.equal(capabilities.mcp, true);
  }
  for (const version of ['2.3.0', '2.2.9', null, undefined, '']) {
    const capabilities = opencodeCapabilities(version);
    assert.equal(capabilities.backgroundCompaction, false, String(version));
    assert.equal(capabilities.forkBeforeTurn, true);
  }
});

test('opencodeModels adds provider instance and driver identity', () => {
  const models = [
    { id: 'm', providerID: 'openai', providerName: 'OpenAI', name: 'M', variants: ['high'], images: true },
  ];
  assert.deepEqual(opencodeModels(models), [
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
  assert.deepEqual(
    opencodeModels(models, 'work').map((model) => [model.instanceId, model.driver]),
    [['work', 'opencode']],
  );
  assert.deepEqual(models[0].instanceId, undefined);
});

test('mapOpenCodeEvent maps text and reasoning deltas and completions', () => {
  const context = { threadId: 't', sessionID: 's' };
  assert.deepEqual(
    mapOpenCodeEvent(
      {
        type: 'session.text.delta',
        data: { sessionID: 's', assistantMessageID: 'a', ordinal: 0, delta: 'hi' },
      },
      context,
    ),
    { type: 'text.delta', threadId: 't', textId: 'a:0', delta: 'hi' },
  );
  assert.deepEqual(
    mapOpenCodeEvent(
      {
        type: 'session.text.ended',
        id: 'e1',
        created: 42,
        data: { sessionID: 's', assistantMessageID: 'a', ordinal: 2, text: 'hello' },
      },
      context,
    ),
    { type: 'text.completed', id: 'e1', threadId: 't', created: 42, textId: 'a:2', text: 'hello' },
  );
  assert.deepEqual(
    mapOpenCodeEvent(
      {
        type: 'session.reasoning.delta',
        data: { sessionID: 's', assistantMessageID: 'r', ordinal: 0, delta: 'think' },
      },
      context,
    ),
    { type: 'reasoning.delta', threadId: 't', reasoningId: 'reasoning:r:0', delta: 'think' },
  );
  assert.deepEqual(
    mapOpenCodeEvent(
      {
        type: 'session.reasoning.ended',
        data: { sessionID: 's', assistantMessageID: 'r', ordinal: 0, text: 'thought' },
      },
      context,
    ),
    { type: 'reasoning.completed', threadId: 't', reasoningId: 'reasoning:r:0', text: 'thought' },
  );
  assert.equal(mapOpenCodeEvent({ type: 'session.text.started', data: { sessionID: 's' } }, context), null);
  assert.equal(mapOpenCodeEvent({ type: 'session.reasoning.started', data: { sessionID: 's' } }, context), null);
});

test('mapOpenCodeEvent maps tool lifecycle events with session-scoped ids and preserves payloads', () => {
  const context = { threadId: 't', sessionID: 's' };
  const content = [{ type: 'text', text: 'ok\n' }];
  const metadata = { filePath: 'a.js', diff: '+x' };
  assert.deepEqual(
    mapOpenCodeEvent(
      { type: 'session.tool.input.started', data: { sessionID: 's', id: 'call_1', name: 'bash' } },
      context,
    ),
    { type: 'tool.started', threadId: 't', toolId: 'tool:s:call_1', name: 'bash' },
  );
  assert.equal(
    mapOpenCodeEvent(
      { type: 'session.tool.input.started', data: { sessionID: 's', id: 'call_q', name: 'question' } },
      context,
    ),
    null,
  );
  assert.deepEqual(
    mapOpenCodeEvent(
      { type: 'session.tool.called', data: { sessionID: 's', id: 'call_1', input: { command: 'echo hi' } } },
      context,
    ),
    { type: 'tool.input', threadId: 't', toolId: 'tool:s:call_1', input: { command: 'echo hi' } },
  );
  assert.deepEqual(
    mapOpenCodeEvent(
      { type: 'session.tool.input.ended', data: { sessionID: 's', id: 'call_1', text: '{"command":"echo"}' } },
      context,
    ),
    { type: 'tool.input', threadId: 't', toolId: 'tool:s:call_1', input: '{"command":"echo"}' },
  );
  assert.deepEqual(
    mapOpenCodeEvent(
      { type: 'session.tool.success', data: { sessionID: 's', id: 'call_1', content, metadata } },
      context,
    ),
    { type: 'tool.completed', threadId: 't', toolId: 'tool:s:call_1', content, metadata },
  );
  assert.deepEqual(
    mapOpenCodeEvent(
      {
        type: 'session.tool.failed',
        data: { sessionID: 's', id: 'call_2', error: { type: 'Tool.Error', message: 'denied' }, content, metadata },
      },
      context,
    ),
    {
      type: 'tool.failed',
      threadId: 't',
      toolId: 'tool:s:call_2',
      error: { message: 'denied' },
      content,
      metadata,
    },
  );
  assert.deepEqual(
    mapOpenCodeEvent({ type: 'session.tool.failed', data: { sessionID: 's', id: 'call_3', error: {} } }, context),
    { type: 'tool.failed', threadId: 't', toolId: 'tool:s:call_3', error: { message: 'Tool failed' } },
  );
  assert.deepEqual(
    mapOpenCodeEvent(
      { type: 'session.tool.success', data: { sessionID: 's', id: 'call_1', content: 'child' } },
      { threadId: 't', sessionID: 's', itemSessionID: 'child-1' },
    ),
    { type: 'tool.completed', threadId: 't', toolId: 'tool:child-1:call_1', content: 'child' },
  );
});

test('mapOpenCodeEvent maps permissions and question requests and resolutions', () => {
  const context = { threadId: 't', sessionID: 's' };
  assert.deepEqual(
    mapOpenCodeEvent(
      {
        type: 'permission.asked',
        data: { sessionID: 's', id: 'p1', action: 'shell', resources: ['echo hi'], save: ['echo *'] },
      },
      context,
    ),
    {
      type: 'permission.requested',
      threadId: 't',
      request: { id: 'p1', name: 'shell', resources: ['echo hi'], save: ['echo *'] },
    },
  );
  assert.deepEqual(
    mapOpenCodeEvent(
      { type: 'permission.asked', data: { sessionID: 's', id: 'p2', action: 'edit', resources: ['a.js'] } },
      context,
    ),
    {
      type: 'permission.requested',
      threadId: 't',
      request: { id: 'p2', name: 'edit', resources: ['a.js'], save: [] },
    },
  );
  assert.deepEqual(
    mapOpenCodeEvent(
      { type: 'permission.replied', data: { sessionID: 's', requestID: 'p1', reply: 'always' } },
      context,
    ),
    { type: 'permission.resolved', threadId: 't', requestId: 'p1', decision: 'always' },
  );
  assert.deepEqual(
    mapOpenCodeEvent({ type: 'permission.replied', data: { sessionID: 's', id: 'p1', reply: 'bogus' } }, context),
    { type: 'permission.resolved', threadId: 't', requestId: 'p1' },
  );

  const form = {
    id: 'f1',
    sessionID: 's',
    title: 'Questions',
    fields: [field({ custom: true, required: true })],
  };
  assert.deepEqual(mapOpenCodeEvent({ type: 'form.created', data: { form } }, context), {
    type: 'question.requested',
    threadId: 't',
    request: {
      id: 'f1',
      title: 'Questions',
      questions: mapOpenCodeForm(form).questions,
    },
  });

  const unsupported = mapOpenCodeEvent(
    {
      type: 'form.created',
      data: { form: { id: 'f2', sessionID: 's', title: 'Bad', fields: [field({ type: 'external' })] } },
    },
    context,
  );
  assert.equal(unsupported.type, 'question.requested');
  assert.equal(unsupported.threadId, 't');
  assert.deepEqual(unsupported.request.questions, []);
  assert.equal(unsupported.request.id, 'f2');
  assert.equal(unsupported.request.title, 'Bad');
  assert.match(unsupported.request.error, /GolemCode can't show a link to open\. The question was declined\./);

  const empty = mapOpenCodeEvent(
    { type: 'form.created', data: { form: { id: 'f3', sessionID: 's', title: 'Empty', fields: [] } } },
    context,
  );
  assert.deepEqual(empty.request.questions, []);
  assert.match(empty.request.error, /an empty form/);

  assert.deepEqual(
    mapOpenCodeEvent(
      { type: 'form.replied', data: { sessionID: 's', requestID: 'f1', answer: { q0: 'Red' } } },
      context,
    ),
    { type: 'question.resolved', threadId: 't', requestId: 'f1' },
  );
  assert.deepEqual(mapOpenCodeEvent({ type: 'form.cancelled', data: { sessionID: 's', id: 'f1' } }, context), {
    type: 'question.resolved',
    threadId: 't',
    requestId: 'f1',
    declined: true,
  });
  assert.deepEqual(
    mapOpenCodeEvent({ type: 'form.replied', data: { sessionID: 's', id: 'f2', reply: 'reject' } }, context),
    { type: 'question.resolved', threadId: 't', requestId: 'f2', declined: true },
  );
});

test('mapOpenCodeEvent maps steer, compaction and turn completion events', () => {
  const context = { threadId: 't', sessionID: 's' };
  assert.deepEqual(
    mapOpenCodeEvent({ type: 'session.inbox.delivered', data: { sessionID: 's', inboxID: 'steer-1' } }, context),
    { type: 'steer.delivered', threadId: 't', steerId: 'steer-1' },
  );
  assert.deepEqual(
    mapOpenCodeEvent({ type: 'session.inbox.cancelled', data: { sessionID: 's', inboxID: 'steer-2' } }, context),
    { type: 'steer.cancelled', threadId: 't', steerId: 'steer-2' },
  );

  assert.deepEqual(
    mapOpenCodeEvent(
      { type: 'session.compaction.started', data: { sessionID: 's', reason: 'manual', inputID: 'msg_in' } },
      context,
    ),
    { type: 'compaction.started', threadId: 't', reason: 'manual', inputId: 'msg_in' },
  );
  assert.deepEqual(
    mapOpenCodeEvent(
      { type: 'session.compaction.ended', data: { sessionID: 's', reason: 'auto', text: 'summary' } },
      context,
    ),
    { type: 'compaction.completed', threadId: 't', reason: 'auto' },
  );
  assert.deepEqual(
    mapOpenCodeEvent(
      {
        type: 'session.compaction.failed',
        data: { sessionID: 's', reason: 'manual', inputID: 'msg_in', error: { message: 'boom' } },
      },
      context,
    ),
    {
      type: 'compaction.failed',
      threadId: 't',
      reason: 'manual',
      inputId: 'msg_in',
      error: { message: 'boom' },
    },
  );

  assert.deepEqual(mapOpenCodeEvent({ type: 'session.execution.succeeded', data: { sessionID: 's' } }, context), {
    type: 'turn.completed',
    threadId: 't',
    status: 'completed',
  });
  assert.deepEqual(mapOpenCodeEvent({ type: 'session.execution.interrupted', data: { sessionID: 's' } }, context), {
    type: 'turn.completed',
    threadId: 't',
    status: 'stopped',
  });
  assert.deepEqual(
    mapOpenCodeEvent(
      { type: 'session.execution.failed', data: { sessionID: 's', error: { message: 'model failed' } } },
      context,
    ),
    { type: 'turn.completed', threadId: 't', status: 'failed', error: { message: 'model failed' } },
  );
  const failed = mapOpenCodeEvent(
    { type: 'session.execution.failed', data: { sessionID: 's', error: { message: 'x'.repeat(4000) } } },
    context,
  );
  assert.equal(failed.type, 'turn.completed');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error.message.length, 1500);
  assert.deepEqual(mapOpenCodeEvent({ type: 'session.execution.failed', data: { sessionID: 's' } }, context), {
    type: 'turn.completed',
    threadId: 't',
    status: 'failed',
    error: { message: 'The provider could not complete this turn.' },
  });
});

test('mapOpenCodeEvent ignores unknown, malformed, and bookkeeping events', () => {
  const context = { threadId: 't', sessionID: 's' };
  for (const event of [
    { type: 'session.created', data: { sessionID: 's', parentID: 't' } },
    { type: 'session.execution.started', data: { sessionID: 's' } },
    { type: 'session.step.started', data: { sessionID: 's' } },
    { type: 'server.connected', data: {} },
    { type: 'unknown.event', data: { sessionID: 's' } },
    { type: 'session.text.delta' },
  ]) {
    assert.equal(mapOpenCodeEvent(event, context), null, event.type);
  }
});
