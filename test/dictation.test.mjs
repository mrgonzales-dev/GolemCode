import assert from 'node:assert/strict';
import { test } from 'node:test';
import { insertDictation } from '../src/renderer/lib/dictation.js';

const current = (text, start = text.length, end = start) => ({ text, selection: { start, end } });

test('inserts at the caret or replaces a selection with spacing fixes', () => {
  assert.deepEqual(insertDictation(current('', 0, 0), '  hello   world  '), {
    text: 'hello world',
    selection: { start: 11, end: 11 },
    inserted: true,
  });
  const replaced = insertDictation(current('Make this better', 5, 9), 'it');
  assert.equal(replaced.text, 'Make it better');
  assert.equal(replaced.selection.start, 7);
  const appended = insertDictation(current('Hello'), 'world');
  assert.equal(appended.text, 'Hello world');
  assert.equal(appended.selection.start, 11);
  const prepended = insertDictation(current('next', 0, 0), 'hello');
  assert.equal(prepended.text, 'hello next');
  assert.equal(prepended.selection.start, 6);
  const between = insertDictation(current('Hello world', 5, 5), 'hi');
  assert.equal(between.text, 'Hello hi world');
  assert.equal(between.selection.start, 8);
});

test('empty transcript leaves text untouched', () => {
  assert.deepEqual(insertDictation(current('abc', 1, 1), '   '), {
    text: 'abc',
    selection: { start: 1, end: 1 },
    inserted: false,
  });
});

test('repairs selections inside surrogate pairs', () => {
  const result = insertDictation(current('😀', 1, 1), 'x');
  assert.equal(result.text, 'x');
  assert.equal(result.selection.start, 1);
});

test('clips inserted transcript to maxLength without exceeding it', () => {
  const result = insertDictation(current('abc'), 'hello', 5);
  assert.equal(result.text, 'abc h');
  assert.equal(result.selection.start, 5);
  assert.equal(result.text.length, 5);
  assert.deepEqual(insertDictation(current('abc'), 'hello', 3), {
    text: 'abc',
    selection: { start: 3, end: 3 },
    inserted: false,
  });
});
