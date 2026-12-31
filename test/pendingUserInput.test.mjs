import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildQuestionAnswers,
  deriveQuestionProgress,
  isQuestionOptionSelected,
  normalizeSelectedOptionValues,
  pendingFormItems,
  questionAnswerText,
  questionDraftKey,
  resolveQuestionAnswer,
  setQuestionCustomAnswer,
  toggleQuestionOption,
} from '../src/renderer/lib/pendingUserInput.js';
import { mapCodexNotification } from '../src/engine/providers/codex/events.mjs';

const single = {
  id: 'q0',
  options: [
    { label: 'Red', value: 'Red' },
    { label: 'Blue', value: 'Blue' },
  ],
  multiSelect: false,
  allowCustomAnswer: true,
};

test('normalizes option values by provider value or trimmed label without explicit values', () => {
  const question = {
    id: 'q',
    options: [{ label: 'Red', value: 'red' }, { label: 'Blue' }, { label: 'Green', value: ' g ' }],
    allowCustomAnswer: true,
  };
  assert.deepEqual(normalizeSelectedOptionValues(question, ['red', ' Blue ', 'red', 'missing', ' g ', 'green']), [
    'red',
    'Blue',
    ' g ',
  ]);
});

test('single and multi select toggles clear custom text and preserve provider values', () => {
  assert.deepEqual(toggleQuestionOption(single, { customAnswer: 'mine', selectedOptionValues: ['Red'] }, 'Blue'), {
    customAnswer: '',
    selectedOptionValues: ['Blue'],
  });
  const multi = {
    id: 'm',
    options: [
      { label: 'A', value: 'A' },
      { label: 'B', value: 'B' },
    ],
    multiSelect: true,
    allowCustomAnswer: false,
  };
  assert.deepEqual(toggleQuestionOption(multi, { selectedOptionValues: ['A'] }, 'B'), {
    customAnswer: '',
    selectedOptionValues: ['A', 'B'],
  });
  assert.deepEqual(toggleQuestionOption(multi, { selectedOptionValues: ['A', 'B'] }, 'A'), {
    customAnswer: '',
    selectedOptionValues: ['B'],
  });
  assert.deepEqual(toggleQuestionOption(multi, { selectedOptionValues: ['A'] }, 'A'), { customAnswer: '' });
  assert.equal(isQuestionOptionSelected(single, { selectedOptionValues: ['Red'] }, 'Red'), true);
  assert.equal(isQuestionOptionSelected(single, { customAnswer: 'Blue', selectedOptionValues: ['Red'] }, 'Red'), false);
});

test('resolves custom answers, required and optional questions, and builds answers', () => {
  assert.equal(resolveQuestionAnswer(single, undefined), null);
  assert.equal(resolveQuestionAnswer(single, { selectedOptionValues: ['Red'] }), 'Red');
  assert.equal(resolveQuestionAnswer(single, { selectedOptionValues: ['Red'], customAnswer: '  Teal  ' }), 'Teal');
  assert.equal(resolveQuestionAnswer(single, { customAnswer: '   ' }), null);
  const locked = { ...single, allowCustomAnswer: false };
  assert.equal(resolveQuestionAnswer(locked, { customAnswer: 'Teal' }), null);
  assert.deepEqual(setQuestionCustomAnswer(locked, { selectedOptionValues: ['Red'] }, 'Teal'), {
    selectedOptionValues: ['Red'],
  });
  assert.deepEqual(setQuestionCustomAnswer(single, { selectedOptionValues: ['Red'] }, 'Teal'), {
    customAnswer: 'Teal',
  });

  const minTwo = {
    id: 'm',
    options: [
      { label: 'A', value: 'A' },
      { label: 'B', value: 'B' },
    ],
    multiSelect: true,
    allowCustomAnswer: false,
    required: true,
    minSelections: 2,
  };
  assert.equal(resolveQuestionAnswer(minTwo, { selectedOptionValues: ['A'] }), null);
  assert.deepEqual(resolveQuestionAnswer(minTwo, { selectedOptionValues: ['A', 'B'] }), ['A', 'B']);
  const optionalMulti = { ...minTwo, required: undefined, minSelections: undefined };
  assert.deepEqual(resolveQuestionAnswer(optionalMulti, undefined), []);

  const optionalChoice = { ...locked, id: 'oc', required: false };
  assert.equal(resolveQuestionAnswer(optionalChoice, undefined), null);
  assert.deepEqual(buildQuestionAnswers([single, optionalChoice], { q0: { selectedOptionValues: ['Blue'] } }), {
    q0: 'Blue',
  });
  assert.deepEqual(
    buildQuestionAnswers([single, optionalChoice], {
      q0: { selectedOptionValues: ['Blue'] },
      oc: { selectedOptionValues: ['Blue'] },
    }),
    { q0: 'Blue', oc: 'Blue' },
  );
});

test('deriveQuestionProgress clamps pagination and reports completion', () => {
  const q1 = { ...single, id: 'q1' };
  const drafts = { q0: { selectedOptionValues: ['Blue'] } };
  const progress = deriveQuestionProgress([single, q1], drafts, 9);
  assert.equal(progress.questionIndex, 1);
  assert.equal(progress.activeQuestion, q1);
  assert.equal(progress.isLastQuestion, true);
  assert.equal(progress.canAdvance, false);
  assert.equal(progress.isComplete, false);
  assert.equal(progress.answeredQuestionCount, 1);
  const done = deriveQuestionProgress([single, q1], { ...drafts, q1: { customAnswer: 'Fine' } }, 0);
  assert.equal(done.isComplete, true);
  assert.equal(done.canAdvance, true);
});

test('formats answer history text and lists pending forms in created order', () => {
  assert.equal(questionAnswerText({ options: [{ label: 'Red', value: 'R' }] }, 'R'), 'Red');
  assert.equal(
    questionAnswerText(
      {
        options: [
          { label: 'A', value: 'A' },
          { label: 'B', value: 'B' },
        ],
      },
      ['A', 'B'],
    ),
    'A, B',
  );
  assert.equal(questionAnswerText({ options: [] }, 'Other'), 'Other');
  assert.equal(questionAnswerText({ options: [] }, []), '');

  const form = (id, created) => ({ id, kind: 'form', status: 'pending', created, questions: [{ id: 'q' }] });
  const turns = [
    { items: [{ id: 'done', kind: 'form', status: 'completed', questions: [{ id: 'q' }] }] },
    {
      items: [form('later', 20), form('earlier', 10), { id: 'empty', kind: 'form', status: 'pending', questions: [] }],
    },
  ];
  assert.deepEqual(
    pendingFormItems(turns).map((item) => item.id),
    ['earlier', 'later'],
  );
  assert.notEqual(questionDraftKey('chat-1', 'f1'), questionDraftKey('chat-2', 'f1'));
});

test('native async choice and free text use the existing composer answer helpers', () => {
  const [, event] = mapCodexNotification(
    'item/completed',
    {
      item: {
        id: 'm',
        type: 'agentMessage',
        text: 'Questions',
        questions: [{ title: 'Color?', options: ['Blue'] }, { title: 'Notes?' }],
      },
    },
    { threadId: 'local' },
  );
  const { id, questions } = event.request;
  const [color, notes] = questions;
  const [form] = pendingFormItems([{ items: [{ id, kind: 'form', status: 'pending', questions }] }]);
  assert.deepEqual(
    buildQuestionAnswers(form.questions, {
      [color.id]: toggleQuestionOption(color, undefined, 'Blue'),
      [notes.id]: setQuestionCustomAnswer(notes, undefined, 'Hello'),
    }),
    { [color.id]: 'Blue', [notes.id]: 'Hello' },
  );
});
