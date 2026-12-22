import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';

const editorViewTheme = EditorView.theme(
  {
    '&': {
      backgroundColor: 'var(--canvas)',
      color: 'var(--primary)',
      fontFamily: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
      fontSize: '13px',
      lineHeight: '1.5',
    },
    '.cm-scroller': {
      overflow: 'auto',
      fontFamily: 'inherit',
    },
    '.cm-content': {
      padding: '14px 0',
      caretColor: 'var(--primary)',
    },
    '.cm-line': {
      padding: '0 16px 0 12px',
    },
    '.cm-gutters': {
      backgroundColor: 'var(--canvas)',
      color: 'var(--soft)',
      border: 'none',
    },
    '.cm-lineNumbers .cm-gutterElement': {
      padding: '0 14px 0 18px',
      minWidth: '48px',
    },
    '.cm-activeLine': {
      backgroundColor: 'color-mix(in srgb, var(--accent) 16%, var(--canvas))',
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'color-mix(in srgb, var(--accent) 16%, var(--canvas))',
      color: 'var(--primary)',
    },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': {
      backgroundColor: 'color-mix(in srgb, var(--accent) 62%, var(--canvas))',
    },
    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: 'var(--primary)',
      borderLeftWidth: '2px',
    },
    '.cm-matchingBracket': {
      backgroundColor: 'var(--hover)',
      outline: 'none',
    },
    '.cm-selectionMatch': {
      backgroundColor: 'var(--hover)',
    },
    '.cm-panels': {
      backgroundColor: 'var(--panel)',
      color: 'var(--primary)',
      border: '1px solid var(--border)',
    },
    '.cm-search': {
      backgroundColor: 'var(--panel)',
      color: 'var(--primary)',
      borderRadius: '12px',
      padding: '6px 10px',
      fontSize: '12px',
    },
    '.cm-search .cm-textfield': {
      backgroundColor: 'var(--canvas)',
      border: '1px solid var(--border)',
      borderRadius: '6px',
      color: 'var(--primary)',
      fontSize: '12px',
      padding: '3px 6px',
    },
    '.cm-search .cm-button': {
      backgroundColor: 'var(--canvas)',
      backgroundImage: 'none',
      border: '1px solid var(--border)',
      borderRadius: '6px',
      color: 'var(--secondary)',
      fontSize: '12px',
    },
    '.cm-search button': {
      color: 'var(--secondary)',
    },
    '.cm-tooltip': {
      backgroundColor: 'var(--panel)',
      border: '1px solid var(--border)',
      borderRadius: '8px',
      color: 'var(--primary)',
    },
  },
  { dark: true },
);

const editorHighlightStyle = HighlightStyle.define([
  {
    tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword, t.operatorKeyword, t.tagName, t.operator],
    color: 'var(--syntax-keyword)',
  },
  { tag: [t.string, t.regexp, t.special(t.string)], color: 'var(--syntax-string)' },
  { tag: [t.number, t.bool, t.null, t.atom], color: 'var(--syntax-number)' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--syntax-comment)' },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.variableName), t.heading],
    color: 'var(--syntax-function)',
  },
  { tag: [t.typeName, t.className, t.namespace, t.standard(t.name)], color: 'var(--syntax-type)' },
  { tag: [t.variableName, t.propertyName, t.attributeName], color: 'var(--primary)' },
  { tag: [t.punctuation, t.bracket], color: 'var(--secondary)' },
]);

export const editorTheme = [
  editorViewTheme,
  syntaxHighlighting(editorHighlightStyle),
  EditorView.cspNonce.of('golemcode-editor'),
];
