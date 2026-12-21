import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  SESSION_SUMMARY_PROMPT,
  SUMMARY_CONTEXT_MAX_CHARS,
  SUMMARY_MAX_CHARS,
  buildSessionSummaryContext,
  buildSessionSummaryPrompt,
  hasCompletedSummaryContext,
  hasSessionSummaryContext,
  sanitizeSessionSummary,
} from '../src/engine/chat/summary.mjs';

const turn = (overrides = {}) => ({
  id: 'turn',
  text: 'do the work',
  attachments: [],
  status: 'completed',
  items: [],
  ...overrides,
});

test('summary context checks cover blank, queued, agent, and completed assistant states', () => {
  assert.equal(hasSessionSummaryContext({ turns: [] }), false);
  assert.equal(hasSessionSummaryContext({ turns: [], queue: [] }), false);
  assert.equal(hasSessionSummaryContext({ turns: [], queue: [{ text: 'later' }] }), true);
  assert.equal(hasSessionSummaryContext({ turns: [] }, { agents: [{ id: 'a' }] }), true);
  assert.equal(hasSessionSummaryContext({ turns: [turn()] }), true);
  assert.equal(
    hasSessionSummaryContext({ turns: [turn({ text: '', items: [{ kind: 'reasoning', text: 'hidden' }] })] }),
    false,
  );
  assert.equal(
    hasCompletedSummaryContext({ turns: [turn({ status: 'running', items: [{ kind: 'text', text: 'partial' }] })] }),
    false,
  );
  assert.equal(
    hasCompletedSummaryContext({ turns: [turn({ status: 'completed', items: [{ kind: 'text', text: 'done' }] })] }),
    true,
  );
  assert.equal(
    hasCompletedSummaryContext({ turns: [turn({ status: 'completed', items: [{ kind: 'tool', name: 'bash' }] })] }),
    false,
  );
});

test('summary context includes live progress, tools, queue, requests, agents, and omits reasoning', () => {
  const record = {
    title: 'Fix login retry',
    turns: [
      turn({
        status: 'completed',
        text: 'Fix the flaky login test and keep the retry queue intact.',
        attachments: ['error.png'],
        items: [
          { kind: 'reasoning', text: 'SECRET_REASONING' },
          { kind: 'text', text: 'Investigating retry queue' },
          { kind: 'tool', name: 'read', status: 'completed', input: { path: 'login.js' }, output: 'file body' },
          { kind: 'permission', name: 'shell', resources: ['npm test'], status: 'completed' },
          { kind: 'form', name: 'Which branch?', status: 'pending' },
        ],
      }),
      turn({
        id: 't2',
        status: 'running',
        text: 'Run the tests now',
        items: [
          { kind: 'text', text: 'Running the login test suite' },
          { kind: 'tool', name: 'bash', status: 'running', input: { command: 'npm test -- login' } },
          { kind: 'steer', status: 'pending', text: 'also check the timeout' },
        ],
      }),
    ],
    queue: [{ text: 'then update README' }],
    queueHeld: true,
  };
  const context = buildSessionSummaryContext(record, {
    status: 'running',
    agents: [{ id: 'a', title: 'Inspect docs', status: 'idle' }],
  });
  assert.match(context, /^Thread: Fix login retry\nStatus: running\nTurns: 2/);
  assert.match(context, /Original request:\nFix the flaky login test/);
  assert.match(context, /Attachments: error\.png/);
  assert.match(context, /Assistant:\nInvestigating retry queue/);
  assert.match(context, /- read \[completed\]/);
  assert.match(context, /Input: \{"path":"login\.js"\}/);
  assert.match(context, /Output: file body/);
  assert.match(context, /- Permission request \[completed\]: shell \(npm test\)/);
  assert.match(context, /- Question \[pending\]: Which branch\?/);
  assert.match(context, /Running the login test suite/);
  assert.match(context, /- bash \[running\]/);
  assert.match(context, /Follow-ups:\n- \[pending\] also check the timeout/);
  assert.match(context, /Background agents:\n- Inspect docs \[idle\]/);
  assert.match(context, /Queued messages \(held\):\n- then update README/);
  assert.equal(context.includes('SECRET_REASONING'), false);
});

test('summary context keeps the original request and latest turns within budget', () => {
  const record = {
    title: 'Long task',
    turns: Array.from({ length: 12 }, (_, index) =>
      turn({
        id: 't' + index,
        text: `request ${index} ` + 'x'.repeat(400),
        items: [{ kind: 'text', text: `answer ${index} ` + 'y'.repeat(1800) }],
      }),
    ),
  };
  const context = buildSessionSummaryContext(record);
  assert.ok(context.length <= SUMMARY_CONTEXT_MAX_CHARS);
  assert.match(context, /Original request:\nrequest 0 /);
  assert.match(context, /request 11 /);
  assert.match(context, /answer 11 /);
  assert.match(context, /earlier turns omitted/);
  assert.equal(context.includes('answer 0 '), false);
});

test('summary prompt starts with exact instruction and sanitizer cleans model output', () => {
  const prompt = buildSessionSummaryPrompt({ title: 'Demo', turns: [turn({ text: 'Hello' })] });
  assert.ok(prompt.startsWith(SESSION_SUMMARY_PROMPT));
  assert.match(prompt, /Thread context:\nThread: Demo/);
  assert.match(prompt, /Do not call tools or modify files/);

  assert.equal(sanitizeSessionSummary('  "Fix the login bug."  '), '"Fix the login bug."');
  assert.equal(sanitizeSessionSummary('Summary: The user is fixing login.'), 'The user is fixing login.');
  assert.equal(sanitizeSessionSummary('```text\nThe user is testing.\n```'), 'The user is testing.');
  assert.equal(sanitizeSessionSummary('   \n '), null);
  assert.equal(sanitizeSessionSummary(null), null);
  assert.equal(sanitizeSessionSummary('a'.repeat(3000)).length, SUMMARY_MAX_CHARS);
});
