import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EDITOR_OPEN_KEY, parseEditorOpen } from '../src/renderer/lib/editorPreferences.js';
import {
  EDITOR_CONFLICT_MESSAGE,
  activeEditorTab,
  activateEditorTab,
  closeEditorTab,
  createEditorSession,
  fileName,
  isEditorConflict,
  joinEditorText,
  languageLabel,
  openEditorTab,
  setEditorTabDirty,
  splitEditorText,
} from '../src/renderer/lib/editorModel.js';
import { EDITOR_CONFLICT_MESSAGE as MAIN_CONFLICT } from '../src/main/editorFiles.mjs';

test('editor open preference key and parsing', () => {
  assert.equal(EDITOR_OPEN_KEY, 'golemcode:editor-open');
  assert.equal(parseEditorOpen(true), true);
  assert.equal(parseEditorOpen('true'), true);
  for (const value of [false, 'false', null, undefined, 'yes', 1]) {
    assert.equal(parseEditorOpen(value), false);
  }
});

test('conflict detection matches the main-process message', () => {
  assert.equal(EDITOR_CONFLICT_MESSAGE, MAIN_CONFLICT);
  assert.equal(isEditorConflict({ message: EDITOR_CONFLICT_MESSAGE }), true);
  assert.equal(isEditorConflict({ message: 'other error' }), false);
  assert.equal(isEditorConflict(new Error(EDITOR_CONFLICT_MESSAGE)), true);
  assert.equal(isEditorConflict(null), false);
  assert.equal(isEditorConflict(undefined), false);
});

test('fileName extracts the base name', () => {
  assert.equal(fileName('src/app.ts'), 'app.ts');
  assert.equal(fileName('app.ts'), 'app.ts');
  assert.equal(fileName('src/nested/app.ts'), 'app.ts');
  assert.equal(fileName(''), '');
});

test('languageLabel maps known extensions and falls back sensibly', () => {
  for (const name of ['a.js', 'a.jsx', 'a.mjs', 'a.cjs']) assert.equal(languageLabel(name), 'JavaScript');
  assert.equal(languageLabel('a.ts'), 'TypeScript');
  assert.equal(languageLabel('a.tsx'), 'TypeScript');
  assert.equal(languageLabel('a.json'), 'JSON');
  assert.equal(languageLabel('a.md'), 'Markdown');
  assert.equal(languageLabel('a.css'), 'CSS');
  assert.equal(languageLabel('a.html'), 'HTML');
  assert.equal(languageLabel('a.py'), 'Python');
  assert.equal(languageLabel('a.rs'), 'Rust');
  assert.equal(languageLabel('src/thing.xyz'), 'XYZ');
  assert.equal(languageLabel('README'), 'Plain Text');
});

test('splitEditorText detects EOL and normalizes to LF', () => {
  assert.deepEqual(splitEditorText('a\r\nb\r\n'), { text: 'a\nb\n', eol: '\r\n' });
  assert.deepEqual(splitEditorText('a\nb\n'), { text: 'a\nb\n', eol: '\n' });
  assert.deepEqual(splitEditorText('a\rb\r'), { text: 'a\nb\n', eol: '\n' });
  assert.deepEqual(splitEditorText(''), { text: '', eol: '\n' });
});

test('joinEditorText restores EOL and round-trips CRLF', () => {
  assert.equal(joinEditorText('a\nb\n', '\r\n'), 'a\r\nb\r\n');
  assert.equal(joinEditorText('a\nb\n', '\n'), 'a\nb\n');
  const split = splitEditorText('one\r\ntwo\r\n');
  assert.equal(joinEditorText(split.text, split.eol), 'one\r\ntwo\r\n');
});

test('session helpers are immutable and manage tabs', () => {
  const empty = createEditorSession();
  assert.deepEqual(empty, { tabs: [], activePath: null });

  const one = openEditorTab(empty, { path: 'src/a.js', kind: 'text' });
  assert.deepEqual(empty, { tabs: [], activePath: null });
  assert.deepEqual(one, {
    tabs: [{ path: 'src/a.js', name: 'a.js', kind: 'text', dirty: false }],
    activePath: 'src/a.js',
  });
  assert.deepEqual(activeEditorTab(one), { path: 'src/a.js', name: 'a.js', kind: 'text', dirty: false });

  const two = openEditorTab(one, { path: 'src/b.ts', kind: 'text' });
  assert.equal(two.tabs.length, 2);
  assert.equal(two.activePath, 'src/b.ts');

  const reopened = openEditorTab(two, { path: 'src/a.js', kind: 'text' });
  assert.equal(reopened.tabs.length, 2);
  assert.equal(reopened.activePath, 'src/a.js');
  assert.equal(two.tabs.length, 2);

  const dirty = setEditorTabDirty(reopened, 'src/a.js', true);
  assert.equal(activeEditorTab(dirty).dirty, true);
  assert.equal(dirty.tabs.find((tab) => tab.path === 'src/b.ts').dirty, false);
  assert.equal(reopened.tabs.find((tab) => tab.path === 'src/a.js').dirty, false);

  const activated = activateEditorTab(dirty, 'src/b.ts');
  assert.equal(activated.activePath, 'src/b.ts');
  assert.equal(dirty.activePath, 'src/a.js');
  assert.deepEqual(activateEditorTab(dirty, 'missing.js'), dirty);

  const three = openEditorTab(activated, { path: 'src/c.css', kind: 'text' });
  const activeMiddle = activateEditorTab(three, 'src/b.ts');
  const closedActiveMiddle = closeEditorTab(activeMiddle, 'src/b.ts');
  assert.deepEqual(
    closedActiveMiddle.tabs.map((tab) => tab.path),
    ['src/a.js', 'src/c.css'],
  );
  assert.equal(closedActiveMiddle.activePath, 'src/c.css');

  const closingLast = closeEditorTab(three, 'src/c.css');
  assert.equal(closingLast.activePath, 'src/b.ts');

  const closedLast = closeEditorTab(closedActiveMiddle, 'src/c.css');
  assert.equal(closedLast.activePath, 'src/a.js');
  const closedFirst = closeEditorTab(closedLast, 'src/a.js');
  assert.deepEqual(closedFirst, { tabs: [], activePath: null });

  const inactiveClose = closeEditorTab(three, 'src/a.js');
  assert.equal(inactiveClose.activePath, 'src/c.css');
  assert.deepEqual(
    inactiveClose.tabs.map((tab) => tab.path),
    ['src/b.ts', 'src/c.css'],
  );

  assert.equal(activeEditorTab(createEditorSession()), null);
  assert.equal(activeEditorTab({ tabs: [], activePath: 'missing.js' }), null);
});
