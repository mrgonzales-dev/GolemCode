import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  TITLE_CONTEXT_MAX_CHARS,
  TITLE_MAX_CHARS,
  buildTitleDigest,
  buildTitlePrompt,
  hasEnoughTitleContext,
  hasTitleContext,
  sanitizeGeneratedTitle,
  visibleTitleMessages,
} from '../src/engine/chat/titles.mjs';

const turn = (overrides = {}) => ({
  text: '',
  attachments: [],
  status: 'completed',
  items: [],
  ...overrides,
});

test('visibleTitleMessages keeps user text, attachment names, and assistant text items only', () => {
  const record = {
    title: 'Old title',
    turns: [
      turn({
        text: 'Fix the login retry',
        attachments: ['error.png'],
        items: [
          { kind: 'reasoning', text: 'thinking' },
          { kind: 'text', text: 'First answer' },
          { kind: 'text', text: 'Second answer' },
          { kind: 'tool', text: 'ignored' },
        ],
      }),
      turn({ text: '   ', items: [{ kind: 'text', text: '   ' }] }),
    ],
  };
  assert.deepEqual(visibleTitleMessages(record), [
    { role: 'USER', text: 'Fix the login retry\n[Attachments: error.png]' },
    { role: 'ASSISTANT', text: 'First answer' },
    { role: 'ASSISTANT', text: 'Second answer' },
  ]);
});

test('hasEnoughTitleContext requires a completed turn with assistant text', () => {
  assert.equal(hasEnoughTitleContext({ turns: [turn({ items: [{ kind: 'text', text: 'Done' }] })] }), true);
  assert.equal(
    hasEnoughTitleContext({
      turns: [turn({ status: 'stopped', items: [{ kind: 'text', text: 'Partial' }] })],
    }),
    false,
  );
  assert.equal(
    hasEnoughTitleContext({
      turns: [turn({ status: 'running', items: [{ kind: 'text', text: 'Streaming' }] })],
    }),
    false,
  );
  assert.equal(hasEnoughTitleContext({ turns: [turn({ items: [{ kind: 'tool', text: 'Done' }] })] }), false);
  assert.equal(hasEnoughTitleContext({ turns: [turn({ items: [{ kind: 'text', text: '  ' }] })] }), false);
});

test('hasTitleContext accepts a user request before any assistant reply', () => {
  assert.equal(hasTitleContext({ turns: [turn({ status: 'running', text: 'Fix login' })] }), true);
  assert.equal(
    hasTitleContext({ turns: [turn({ status: 'running', text: '   ', attachments: ['error.png'] })] }),
    true,
  );
  assert.equal(hasTitleContext({ turns: [turn({ items: [{ kind: 'text', text: 'Done' }] })] }), true);
  assert.equal(hasTitleContext({ turns: [turn({ status: 'running', text: '   ' })] }), false);
  assert.equal(hasTitleContext({ turns: [turn({ items: [{ kind: 'tool', name: 'bash' }] })] }), false);
  assert.equal(hasTitleContext({ turns: [] }), false);
});

test('buildTitleDigest clips messages and drops earliest context over budget', () => {
  const small = { turns: [turn({ text: 'Hi', items: [{ kind: 'text', text: 'Hello' }] })] };
  assert.equal(buildTitleDigest(small), 'USER:\nHi\n\nASSISTANT:\nHello');

  const long = {
    turns: Array.from({ length: 12 }, (_, index) =>
      turn({
        text: `request ${index} ` + 'x'.repeat(900),
        items: [{ kind: 'text', text: `answer ${index} ` + 'y'.repeat(900) }],
      }),
    ),
  };
  const digest = buildTitleDigest(long);
  assert.ok(digest.length <= TITLE_CONTEXT_MAX_CHARS);
  assert.ok(digest.startsWith('[Earlier conversation omitted]\n\n'));
  assert.ok(digest.includes('request 11'));
  assert.ok(!digest.includes('request 0 '));
});

test('buildTitlePrompt includes current title, digest, and output rules', () => {
  const record = {
    title: 'Old title',
    turns: [turn({ text: 'Fix the login retry', items: [{ kind: 'text', text: 'Fixed retry queue' }] })],
  };
  const prompt = buildTitlePrompt(record);
  assert.match(prompt, /Current title: "Old title"/);
  assert.match(prompt, /Conversation:\nUSER:\nFix the login retry\n\nASSISTANT:\nFixed retry queue/);
  assert.match(prompt, /Return only the title on one line/);
  assert.match(prompt, /Do not call tools or modify files/);
});

test('sanitizeGeneratedTitle cleans model output and rejects empty/sentinel titles', () => {
  assert.equal(sanitizeGeneratedTitle('  "Fix the   login bug."  '), 'Fix the login bug');
  assert.equal(sanitizeGeneratedTitle('Title: Ship retry queue'), 'Ship retry queue');
  assert.equal(sanitizeGeneratedTitle('```text\nFix login retry\n```'), 'Fix login retry');
  assert.equal(sanitizeGeneratedTitle('## Login retry fix\nExtra explanation'), 'Login retry fix');
  assert.equal(sanitizeGeneratedTitle('"New chat"'), null);
  assert.equal(sanitizeGeneratedTitle('   \n  '), null);
  assert.equal(sanitizeGeneratedTitle(null), null);
  assert.equal(sanitizeGeneratedTitle('a'.repeat(120)).length, TITLE_MAX_CHARS);
});
