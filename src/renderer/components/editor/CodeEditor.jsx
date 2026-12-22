import { useEffect, useRef } from 'react';
import { defaultKeymap } from '@codemirror/commands';
import { LanguageDescription, bracketMatching } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';
import { fileName } from '../../lib/editorModel.js';
import { editorTheme } from './editorTheme.js';

function createEditorState({ text, entry, key, stateCache, handlersRef }) {
  const state = EditorState.create({
    doc: text,
    extensions: [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightActiveLine(),
      bracketMatching(),
      EditorState.readOnly.of(true),
      keymap.of([...defaultKeymap, ...searchKeymap]),
      search({ top: true }),
      EditorView.updateListener.of((update) => {
        const handlers = handlersRef.current;
        entry.state = update.state;
        stateCache.set(key, entry);
        if (update.selectionSet) {
          const head = update.state.selection.main.head;
          const line = update.state.doc.lineAt(head);
          handlers.onCursorChange?.({ line: line.number, column: head - line.from + 1 });
        }
      }),
      entry.languageCompartment.of([]),
      ...editorTheme,
    ],
  });
  entry.state = state;
  return state;
}

export function CodeEditor({
  documentKey,
  initialText,
  revision,
  languagePath,
  reveal,
  stateCache,
  controllerRef,
  onCursorChange,
}) {
  const hostRef = useRef(null);
  const viewRef = useRef(null);
  const activeEntryRef = useRef(null);
  const handlersRef = useRef({ onCursorChange });

  useEffect(() => {
    handlersRef.current = { onCursorChange };
  }, [onCursorChange]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let entry = stateCache.get(documentKey);
    if (!entry || entry.revision !== revision) {
      const nextEntry = { state: null, revision, languageCompartment: new Compartment() };
      createEditorState({
        text: initialText ?? '',
        entry: nextEntry,
        key: documentKey,
        stateCache,
        handlersRef,
      });
      stateCache.set(documentKey, nextEntry);
      entry = nextEntry;
    }
    activeEntryRef.current = entry;
    let view = viewRef.current;
    if (!view) {
      view = new EditorView({ state: entry.state, parent: host });
      viewRef.current = view;
    } else if (view.state !== entry.state) {
      view.setState(entry.state);
    }
    if (controllerRef) {
      controllerRef.current = {
        focus: () => view.focus(),
        requestMeasure: () => view.requestMeasure(),
      };
    }
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    handlersRef.current.onCursorChange?.({ line: line.number, column: head - line.from + 1 });
  }, [documentKey, revision, initialText, stateCache, controllerRef]);

  useEffect(() => {
    if (!languagePath) return undefined;
    const description = LanguageDescription.matchFilename(languages, fileName(languagePath));
    if (!description) return undefined;
    let cancelled = false;
    const targetEntry = activeEntryRef.current;
    void description
      .load()
      .then((support) => {
        if (cancelled || !targetEntry || activeEntryRef.current !== targetEntry) return;
        const view = viewRef.current;
        if (!view) return;
        view.dispatch({ effects: targetEntry.languageCompartment.reconfigure(support) });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [languagePath, documentKey, revision]);

  const revealToken = reveal?.token;
  const revealLine = reveal?.line;
  useEffect(() => {
    if (revealToken === null || revealToken === undefined || !(revealLine >= 1)) return;
    const view = viewRef.current;
    if (!view) return;
    const targetLine = Math.min(Math.max(1, Math.trunc(revealLine)), view.state.doc.lines);
    const line = view.state.doc.line(targetLine);
    view.dispatch({
      selection: { anchor: line.from },
      effects: EditorView.scrollIntoView(line.from, { y: 'center' }),
    });
    view.focus();
  }, [revealToken, revealLine]);

  useEffect(
    () => () => {
      viewRef.current?.destroy();
      viewRef.current = null;
      activeEntryRef.current = null;
    },
    [],
  );

  useEffect(
    () => () => {
      if (controllerRef) controllerRef.current = null;
    },
    [controllerRef],
  );

  return <div className="editor-codemirror" ref={hostRef} />;
}
