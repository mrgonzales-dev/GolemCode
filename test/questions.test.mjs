import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formAnswer, formQuestions } from '../src/engine/chat/questions.mjs';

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

test('formQuestions maps supported string and multiselect fields with T3 defaults', () => {
  const result = formQuestions({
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

test('formQuestions rejects unsupported OpenCode form field kinds', () => {
  for (const [overrides, reason] of [
    [{ type: 'external' }, 'a link to open'],
    [{ type: 'number' }, 'a number value'],
    [{ type: 'boolean' }, 'a boolean value'],
    [{ hidden: true }, 'a hidden field'],
    [{ when: [{ key: 'other' }] }, 'a field that depends on another'],
  ]) {
    assert.deepEqual(formQuestions({ fields: [field(overrides)] }), { unsupported: reason });
  }
  assert.deepEqual(formQuestions({ fields: [] }), { questions: [] });
});

test('formAnswer serializes strings, arrays and explicit empty optional multiselects', () => {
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
    formAnswer(form, { single: 'Blue', multi: ['A', 'B'], optionalMulti: [], free: 'custom', skipped: '' }),
    { single: 'Blue', multi: ['A', 'B'], optionalMulti: [], free: 'custom' },
  );
  assert.deepEqual(formAnswer(form, {}), {});
});
