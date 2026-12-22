import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EDITOR_OPEN_KEY, parseEditorOpen } from '../src/renderer/lib/editorPreferences.js';
import {
  activeEditorTab,
  activateEditorTab,
  closeEditorTab,
  createEditorSession,
  fileName,
  languageLabel,
  openEditorTab,
  splitEditorText,
} from '../src/renderer/lib/editorModel.js';

test('editor open preference key and parsing', () => {
  assert.equal(EDITOR_OPEN_KEY, 'golemcode:editor-open');
  assert.equal(parseEditorOpen(true), true);
  assert.equal(parseEditorOpen('true'), true);
  for (const value of [false, 'false', null, undefined, 'yes', 1]) {
    assert.equal(parseEditorOpen(value), false);
  }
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

test('splitEditorText detects EOL and normalizes to LF for display', () => {
  assert.deepEqual(splitEditorText('a\r\nb\r\n'), { text: 'a\nb\n', eol: '\r\n' });
  assert.deepEqual(splitEditorText('a\nb\n'), { text: 'a\nb\n', eol: '\n' });
  assert.deepEqual(splitEditorText('a\rb\r'), { text: 'a\nb\n', eol: '\n' });
  assert.deepEqual(splitEditorText(''), { text: '', eol: '\n' });
});

test('session helpers are immutable and manage tabs', () => {
  const empty = createEditorSession();
  assert.deepEqual(empty, { tabs: [], activePath: null });

  const one = openEditorTab(empty, { path: 'src/a.js', kind: 'text' });
  assert.deepEqual(empty, { tabs: [], activePath: null });
  assert.deepEqual(one, {
    tabs: [{ path: 'src/a.js', name: 'a.js', kind: 'text' }],
    activePath: 'src/a.js',
  });
  assert.deepEqual(activeEditorTab(one), { path: 'src/a.js', name: 'a.js', kind: 'text' });

  const two = openEditorTab(one, { path: 'src/b.ts', kind: 'text' });
  assert.equal(two.tabs.length, 2);
  assert.equal(two.activePath, 'src/b.ts');

  const reopened = openEditorTab(two, { path: 'src/a.js', kind: 'text' });
  assert.equal(reopened.tabs.length, 2);
  assert.equal(reopened.activePath, 'src/a.js');
  assert.equal(two.tabs.length, 2);

  const activated = activateEditorTab(reopened, 'src/b.ts');
  assert.equal(activated.activePath, 'src/b.ts');
  assert.equal(reopened.activePath, 'src/a.js');
  assert.deepEqual(activateEditorTab(reopened, 'missing.js'), reopened);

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
  assert.equal(activeEditorTab({ tabs: [], activePath: 'a.js' }), null);
});
