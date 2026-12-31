import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  codexPermissionReply,
  codexUserInputResponse,
  describeCodexServerRequest,
  mapCodexNotification,
  mapCodexTurnCompleted,
} from '../src/engine/providers/codex/events.mjs';

const context = { threadId: 'chat-1', nativeThreadId: 'codex-thread-1' };

test('maps agent and plan deltas/completed messages into neutral text events', () => {
  assert.deepEqual(
    mapCodexNotification(
      'item/agentMessage/delta',
      { threadId: 'codex-thread-1', itemId: 'msg-1', delta: 'Hel', emittedAtMs: 1100 },
      context,
    ),
    [{ type: 'text.delta', threadId: 'chat-1', created: 1100, textId: 'msg-1', delta: 'Hel' }],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/plan/delta',
      { threadId: 'codex-thread-1', itemId: 'plan-1', delta: 'Step', emittedAtMs: 1110 },
      context,
    ),
    [{ type: 'text.delta', threadId: 'chat-1', created: 1110, textId: 'plan-1', delta: 'Step' }],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/completed',
      { threadId: 'codex-thread-1', item: { type: 'agentMessage', id: 'msg-1', text: 'Hello' }, completedAtMs: 1200 },
      context,
    ),
    [{ type: 'text.completed', threadId: 'chat-1', created: 1200, textId: 'msg-1', text: 'Hello' }],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/completed',
      { threadId: 'codex-thread-1', item: { type: 'plan', id: 'plan-1', text: 'Plan body' } },
      context,
    ),
    [{ type: 'text.completed', threadId: 'chat-1', textId: 'plan-1', text: 'Plan body' }],
  );
  assert.deepEqual(
    mapCodexNotification('item/agentMessage/delta', { threadId: 'codex-thread-1', itemId: 'm', delta: '' }, context),
    [],
  );
  assert.deepEqual(mapCodexNotification('item/unknown', { threadId: 'codex-thread-1' }, context), []);
});

test('maps reasoning deltas and completed summaries/content', () => {
  assert.deepEqual(
    mapCodexNotification(
      'item/reasoning/summaryTextDelta',
      { threadId: 'codex-thread-1', itemId: 'rs-1', delta: 'think ', emittedAtMs: 1300 },
      context,
    ),
    [{ type: 'reasoning.delta', threadId: 'chat-1', created: 1300, reasoningId: 'rs-1', delta: 'think ' }],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/reasoning/textDelta',
      { threadId: 'codex-thread-1', itemId: 'rs-1', delta: 'more' },
      context,
    ),
    [{ type: 'reasoning.delta', threadId: 'chat-1', reasoningId: 'rs-1', delta: 'more' }],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/completed',
      {
        threadId: 'codex-thread-1',
        item: { type: 'reasoning', id: 'rs-1', summary: ['first', 'second'], content: ['detail'] },
        completedAtMs: 1400,
      },
      context,
    ),
    [
      {
        type: 'reasoning.completed',
        threadId: 'chat-1',
        created: 1400,
        reasoningId: 'rs-1',
        text: 'first\nsecond\ndetail',
      },
    ],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/completed',
      { threadId: 'codex-thread-1', item: { type: 'reasoning', id: 'rs-2', summary: [], content: [] } },
      context,
    ),
    [],
  );
  assert.deepEqual(
    mapCodexNotification('item/reasoning/textDelta', { threadId: 'codex-thread-1', itemId: 'rs', delta: '' }, context),
    [],
  );
});

test('maps context compaction notifications with manual/auto reason and inputId', () => {
  assert.deepEqual(
    mapCodexNotification(
      'item/started',
      { threadId: 'codex-thread-1', item: { type: 'contextCompaction', id: 'c1' }, startedAtMs: 1500 },
      { ...context, compaction: { inputId: 'in-1' } },
    ),
    [{ type: 'compaction.started', threadId: 'chat-1', created: 1500, reason: 'manual', inputId: 'in-1' }],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/completed',
      { threadId: 'codex-thread-1', item: { type: 'contextCompaction', id: 'c1' }, completedAtMs: 1600 },
      context,
    ),
    [{ type: 'compaction.completed', threadId: 'chat-1', created: 1600, reason: 'auto' }],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/started',
      { threadId: 'codex-thread-1', item: { type: 'agentMessage', id: 'a', text: 'x' } },
      context,
    ),
    [],
  );
});

test('maps terminal turn states and bounds failure messages', () => {
  assert.deepEqual(mapCodexTurnCompleted({ id: 't1', status: 'completed' }, { threadId: 'chat-1' }), {
    type: 'turn.completed',
    threadId: 'chat-1',
    status: 'completed',
  });
  assert.deepEqual(
    mapCodexTurnCompleted({ id: 't2', status: 'failed', error: { message: 'boom' } }, { threadId: 'chat-1' }),
    {
      type: 'turn.completed',
      threadId: 'chat-1',
      status: 'failed',
      error: { message: 'boom' },
    },
  );
  assert.deepEqual(mapCodexTurnCompleted({ id: 't3', status: 'failed', error: null }, { threadId: 'chat-1' }), {
    type: 'turn.completed',
    threadId: 'chat-1',
    status: 'failed',
    error: { message: 'The provider could not complete this turn.' },
  });
  const long = mapCodexTurnCompleted(
    { id: 't4', status: 'failed', error: { message: 'x'.repeat(3000) } },
    { threadId: 'chat-1' },
  );
  assert.equal(long.error.message.length, 1500);
  assert.deepEqual(mapCodexTurnCompleted({ id: 't5', status: 'interrupted' }, { threadId: 'chat-1' }), {
    type: 'turn.completed',
    threadId: 'chat-1',
    status: 'stopped',
  });
  assert.equal(mapCodexTurnCompleted({ id: 't6', status: 'inProgress' }, { threadId: 'chat-1' }), null);
});

test('maps commandExecution and fileChange tool lifecycle events with metadata and output limits', () => {
  assert.deepEqual(
    mapCodexNotification(
      'item/started',
      {
        threadId: 'codex-thread-1',
        item: { type: 'commandExecution', id: 'exec-1', command: 'echo hi', status: 'inProgress' },
        startedAtMs: 2000,
      },
      context,
    ),
    [
      { type: 'tool.started', threadId: 'chat-1', created: 2000, toolId: 'exec-1', name: 'shell' },
      { type: 'tool.input', threadId: 'chat-1', created: 2000, toolId: 'exec-1', input: { command: 'echo hi' } },
    ],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/completed',
      {
        threadId: 'codex-thread-1',
        item: { type: 'commandExecution', id: 'exec-1', status: 'completed', aggregatedOutput: 'hi\n' },
        completedAtMs: 2100,
      },
      context,
    ),
    [
      {
        type: 'tool.completed',
        threadId: 'chat-1',
        created: 2100,
        toolId: 'exec-1',
        content: [{ type: 'text', text: 'hi\n' }],
      },
    ],
  );
  const long = mapCodexNotification(
    'item/completed',
    {
      threadId: 'codex-thread-1',
      item: {
        type: 'commandExecution',
        id: 'exec-2',
        status: 'failed',
        exitCode: 2,
        aggregatedOutput: 'x'.repeat(25000),
      },
    },
    context,
  );
  assert.equal(long.length, 1);
  assert.equal(long[0].type, 'tool.failed');
  assert.equal(long[0].error.message, 'Command failed with exit code 2.');
  assert.equal(long[0].content[0].text.length, 20000);
  assert.equal(
    mapCodexNotification(
      'item/completed',
      { threadId: 'codex-thread-1', item: { type: 'commandExecution', id: 'exec-3', status: 'declined' } },
      context,
    )[0].error.message,
    'Command did not finish.',
  );

  assert.deepEqual(
    mapCodexNotification(
      'item/started',
      {
        threadId: 'codex-thread-1',
        item: {
          type: 'fileChange',
          id: 'fc-1',
          status: 'inProgress',
          changes: [
            { path: 'src/a.js', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new' },
            { path: 'src/b.js', kind: { type: 'add' }, diff: '+new file' },
          ],
        },
        startedAtMs: 2200,
      },
      context,
    ),
    [
      { type: 'tool.started', threadId: 'chat-1', created: 2200, toolId: 'fc-1', name: 'write' },
      {
        type: 'tool.input',
        threadId: 'chat-1',
        created: 2200,
        toolId: 'fc-1',
        input: { filePath: 'src/a.js, src/b.js' },
      },
    ],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/completed',
      {
        threadId: 'codex-thread-1',
        item: {
          type: 'fileChange',
          id: 'fc-1',
          status: 'completed',
          changes: [
            { path: 'src/a.js', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new' },
            { path: 'src/b.js', kind: { type: 'delete' }, diff: '-gone' },
          ],
        },
        completedAtMs: 2300,
      },
      context,
    ),
    [
      {
        type: 'tool.completed',
        threadId: 'chat-1',
        created: 2300,
        toolId: 'fc-1',
        content: [{ type: 'text', text: 'src/a.js\nsrc/b.js' }],
        metadata: {
          files: [
            { file: 'src/a.js', path: 'src/a.js', status: 'modified', patch: '@@ -1 +1 @@\n-old\n+new' },
            { file: 'src/b.js', path: 'src/b.js', status: 'deleted', patch: '-gone' },
          ],
        },
      },
    ],
  );
  const failedFile = mapCodexNotification(
    'item/completed',
    {
      threadId: 'codex-thread-1',
      item: {
        type: 'fileChange',
        id: 'fc-2',
        status: 'declined',
        changes: [{ path: 'x.txt', kind: { type: 'add' }, diff: '+x' }],
      },
    },
    context,
  )[0];
  assert.equal(failedFile.type, 'tool.failed');
  assert.equal(failedFile.error.message, 'The file edit was declined.');
  assert.equal(failedFile.metadata.files[0].status, 'added');
});

test('maps mcp, dynamic, webSearch, imageView, and collab tool items', () => {
  assert.deepEqual(
    mapCodexNotification(
      'item/started',
      {
        threadId: 'codex-thread-1',
        item: { type: 'mcpToolCall', id: 'mcp-1', server: 'github', tool: 'search', arguments: { q: 'x' } },
      },
      context,
    ),
    [
      { type: 'tool.started', threadId: 'chat-1', toolId: 'mcp-1', name: 'github.search' },
      { type: 'tool.input', threadId: 'chat-1', toolId: 'mcp-1', input: { q: 'x' } },
    ],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/completed',
      {
        threadId: 'codex-thread-1',
        item: {
          type: 'mcpToolCall',
          id: 'mcp-1',
          server: 'github',
          tool: 'search',
          status: 'completed',
          result: { content: [{ type: 'text', text: 'found' }], structuredContent: { ok: true } },
        },
      },
      context,
    ),
    [{ type: 'tool.completed', threadId: 'chat-1', toolId: 'mcp-1', content: [{ type: 'text', text: 'found' }] }],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/completed',
      {
        threadId: 'codex-thread-1',
        item: {
          type: 'mcpToolCall',
          id: 'mcp-2',
          server: 'github',
          tool: 'fail',
          status: 'failed',
          error: { message: 'denied' },
          result: { content: [], structuredContent: { why: 'no' } },
        },
      },
      context,
    ),
    [
      {
        type: 'tool.failed',
        threadId: 'chat-1',
        toolId: 'mcp-2',
        error: { message: 'denied' },
        content: [{ type: 'text', text: '{"why":"no"}' }],
      },
    ],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/completed',
      {
        threadId: 'codex-thread-1',
        item: {
          type: 'dynamicToolCall',
          id: 'dyn-1',
          namespace: 'ns',
          tool: 'run',
          arguments: { a: 1 },
          status: 'completed',
          contentItems: [
            { type: 'inputText', text: 'one' },
            { type: 'inputText', text: 'two' },
          ],
        },
      },
      context,
    ),
    [
      {
        type: 'tool.completed',
        threadId: 'chat-1',
        toolId: 'dyn-1',
        content: [{ type: 'text', text: 'one\ntwo' }],
      },
    ],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/started',
      { threadId: 'codex-thread-1', item: { type: 'webSearch', id: 'ws-1', query: 'golem' } },
      context,
    ),
    [
      { type: 'tool.started', threadId: 'chat-1', toolId: 'ws-1', name: 'web_search' },
      { type: 'tool.input', threadId: 'chat-1', toolId: 'ws-1', input: { query: 'golem' } },
    ],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/completed',
      {
        threadId: 'codex-thread-1',
        item: { type: 'webSearch', id: 'ws-1', query: 'golem', results: [{ title: 'G' }] },
      },
      context,
    ),
    [
      {
        type: 'tool.completed',
        threadId: 'chat-1',
        toolId: 'ws-1',
        content: [{ type: 'text', text: '[{"title":"G"}]' }],
      },
    ],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/started',
      { threadId: 'codex-thread-1', item: { type: 'imageView', id: 'img-1', path: '/tmp/a.png' } },
      context,
    ),
    [
      { type: 'tool.started', threadId: 'chat-1', toolId: 'img-1', name: 'read' },
      { type: 'tool.input', threadId: 'chat-1', toolId: 'img-1', input: { filePath: '/tmp/a.png' } },
    ],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/completed',
      { threadId: 'codex-thread-1', item: { type: 'imageView', id: 'img-1', path: '/tmp/a.png' } },
      context,
    ),
    [{ type: 'tool.completed', threadId: 'chat-1', toolId: 'img-1' }],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/started',
      {
        threadId: 'codex-thread-1',
        item: { type: 'collabAgentToolCall', id: 'agent-1', tool: 'spawnAgent', prompt: 'do it' },
      },
      context,
    ),
    [
      { type: 'tool.started', threadId: 'chat-1', toolId: 'agent-1', name: 'spawnAgent' },
      { type: 'tool.input', threadId: 'chat-1', toolId: 'agent-1', input: { prompt: 'do it' } },
    ],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/completed',
      {
        threadId: 'codex-thread-1',
        item: { type: 'collabAgentToolCall', id: 'agent-1', tool: 'spawnAgent', status: 'failed' },
      },
      context,
    ),
    [
      {
        type: 'tool.failed',
        threadId: 'chat-1',
        toolId: 'agent-1',
        error: { message: 'The agent tool call failed.' },
      },
    ],
  );
  assert.deepEqual(
    mapCodexNotification(
      'item/started',
      { threadId: 'codex-thread-1', item: { type: 'commandExecution', command: 'x' } },
      context,
    ),
    [],
  );
});

test('describes Codex runtime requests as neutral permissions or normalized questions', () => {
  assert.deepEqual(
    describeCodexServerRequest(
      'item/commandExecution/requestApproval',
      { threadId: 't', command: 'rm -rf build', cwd: '/work', reason: 'clean', approvalId: null, itemId: 'e1' },
      900,
    ),
    {
      kind: 'permission',
      request: {
        id: 'codex-request:900',
        name: 'Run command',
        resources: ['rm -rf build', '/work', 'clean'],
        save: ['command'],
      },
    },
  );
  assert.deepEqual(
    describeCodexServerRequest(
      'execCommandApproval',
      { conversationId: 't', command: ['echo', 'hi'], cwd: '/w', reason: '' },
      901,
    ),
    {
      kind: 'permission',
      request: {
        id: 'codex-request:901',
        name: 'Run command',
        resources: ['echo hi', '/w'],
        save: ['command'],
      },
    },
  );
  assert.deepEqual(
    describeCodexServerRequest(
      'item/fileChange/requestApproval',
      { threadId: 't', itemId: 'f1', grantRoot: '/work/sub', reason: 'write here' },
      902,
    ),
    {
      kind: 'permission',
      request: {
        id: 'codex-request:902',
        name: 'Edit files',
        resources: ['/work/sub', 'write here'],
        save: ['file-change'],
      },
    },
  );
  assert.deepEqual(
    describeCodexServerRequest(
      'item/permissions/requestApproval',
      {
        threadId: 't',
        itemId: 'p1',
        cwd: '/work',
        reason: 'need access',
        permissions: { fileSystem: { read: ['/work/a'], write: ['/work/b'] }, network: null },
      },
      903,
    ),
    {
      kind: 'permission',
      request: {
        id: 'codex-request:903',
        name: 'Grant permissions',
        resources: ['read: /work/a', 'write: /work/b', 'need access', '/work'],
        save: ['permissions'],
      },
    },
  );
  assert.deepEqual(
    describeCodexServerRequest(
      'mcpServer/elicitation/request',
      { threadId: 't', serverName: 'Browser', message: 'Allow page access?', url: 'https://example.com', mode: 'url' },
      904,
    ),
    {
      kind: 'permission',
      request: {
        id: 'codex-request:904',
        name: 'Allow Browser',
        resources: ['Allow page access?', 'https://example.com'],
        save: [],
      },
    },
  );
  assert.deepEqual(
    describeCodexServerRequest(
      'item/tool/requestUserInput',
      {
        threadId: 't',
        itemId: 'call_1',
        questions: [
          {
            id: 'schema_preference',
            header: 'Fixture',
            question: 'Strict or flexible?',
            isOther: true,
            isSecret: false,
            options: [
              { label: 'Strict (Recommended)', description: 'Tight validation' },
              { label: 'Flexible', description: '' },
            ],
          },
          { id: 'no_options', header: '', question: '', isOther: false, options: null },
        ],
      },
      905,
    ),
    {
      kind: 'question',
      request: {
        id: 'codex-request:905',
        title: 'Input requested',
        questions: [
          {
            id: 'schema_preference',
            header: 'Fixture',
            question: 'Strict or flexible?',
            options: [
              { label: 'Strict (Recommended)', value: 'Strict (Recommended)', description: 'Tight validation' },
              { label: 'Flexible', value: 'Flexible', description: 'Flexible' },
            ],
            multiSelect: false,
            allowCustomAnswer: true,
            required: true,
          },
          {
            id: 'no_options',
            header: 'Question',
            question: 'Question',
            options: [],
            multiSelect: false,
            allowCustomAnswer: false,
            required: true,
          },
        ],
      },
    },
  );
  assert.equal(describeCodexServerRequest('unknown/method', {}, 906), null);
});

test('translates approval decisions and user input answers to Codex native shapes', () => {
  const command = { threadId: 't', itemId: 'e1', command: 'rm', approvalId: 'a1' };
  assert.deepEqual(codexPermissionReply('item/commandExecution/requestApproval', 'once', command), {
    decision: 'accept',
  });
  assert.deepEqual(codexPermissionReply('item/commandExecution/requestApproval', 'always', command), {
    decision: 'acceptForSession',
  });
  assert.deepEqual(codexPermissionReply('item/fileChange/requestApproval', 'reject', command), {
    decision: 'decline',
  });
  assert.deepEqual(codexPermissionReply('item/fileChange/requestApproval', 'cancel', command), {
    decision: 'cancel',
  });
  assert.equal(codexPermissionReply('execCommandApproval', 'once', command), 'approved');
  assert.equal(codexPermissionReply('execCommandApproval', 'always', command), 'approved_for_session');
  assert.deepEqual(codexPermissionReply('applyPatchApproval', 'reject', command), {
    denied: { rejection: 'User declined the request.' },
  });
  assert.equal(codexPermissionReply('applyPatchApproval', 'cancel', command), 'abort');
  const permissions = { permissions: { fileSystem: { write: ['/w'] }, network: null } };
  assert.deepEqual(codexPermissionReply('item/permissions/requestApproval', 'once', permissions), {
    permissions: { fileSystem: { write: ['/w'] }, network: null },
    scope: 'turn',
  });
  assert.deepEqual(codexPermissionReply('item/permissions/requestApproval', 'always', permissions), {
    permissions: { fileSystem: { write: ['/w'] }, network: null },
    scope: 'session',
  });
  assert.deepEqual(codexPermissionReply('item/permissions/requestApproval', 'reject', permissions), {
    permissions: {},
    scope: 'turn',
  });
  assert.deepEqual(codexPermissionReply('mcpServer/elicitation/request', 'once', {}), {
    action: 'accept',
    content: null,
    _meta: null,
  });
  assert.deepEqual(codexPermissionReply('mcpServer/elicitation/request', 'reject', {}), {
    action: 'decline',
    content: null,
    _meta: null,
  });
  assert.deepEqual(codexPermissionReply('mcpServer/elicitation/request', 'cancel', {}), {
    action: 'cancel',
    content: null,
    _meta: null,
  });

  assert.deepEqual(codexUserInputResponse({ choice: 'A', multi: ['x', 'y'], empty: '', skipped: null }), {
    answers: { choice: { answers: ['A'] }, multi: { answers: ['x', 'y'] } },
  });
  assert.deepEqual(codexUserInputResponse(null), { answers: {} });
  assert.deepEqual(codexUserInputResponse({}), { answers: {} });
});

test('maps Codex async questions beside the original assistant text', () => {
  const item = {
    id: 'msg-async',
    type: 'agentMessage',
    text: 'Which color?',
    questions: [
      { title: 'Which color?', options: ['Blue', 'Green', 'Blue'] },
      {},
      { title: 'Any notes?', options: null },
    ],
  };
  const events = mapCodexNotification('item/completed', { item }, context);
  assert.deepEqual(events[0], { type: 'text.completed', threadId: 'chat-1', textId: item.id, text: item.text });
  assert.equal(events[1].type, 'question.requested');
  assert.equal(events[1].threadId, 'chat-1');
  assert.equal(events[1].request.id, 'codex-async:msg-async');
  assert.equal(events[1].request.answerChannel, 'codex-async');
  const [choice, notes] = events[1].request.questions;
  assert.deepEqual(
    choice.options.map(({ value }) => value),
    ['Blue', 'Green'],
  );
  assert.equal(notes.id, 'codex-async:msg-async:2');
  assert.deepEqual(notes.options, []);
  assert.equal(notes.allowCustomAnswer, true);
  assert.deepEqual(mapCodexNotification('item/completed', { item: { ...item, questions: [null, {}] } }, context), [
    events[0],
  ]);
});
