// SPDX-License-Identifier: AGPL-3.0-only
// The canvas editor (ADR 0068): CodeMirror 6 on the shared Markdown text,
// with the others' cursors, a formatting toolbar and the passages that have
// comments marked. Loaded only when someone edits.
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BoldIcon,
  CodeIcon,
  Heading2Icon,
  ItalicIcon,
  LinkIcon,
  ListChecksIcon,
  ListIcon,
  ListOrderedIcon,
  TableIcon,
  TextQuoteIcon,
  type LucideIcon,
} from 'lucide-react';
import {
  EditorSelection,
  EditorState,
  StateEffect,
  StateField,
  type ChangeSpec,
  type Range,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  keymap,
  placeholder as placeholderExt,
  type DecorationSet,
} from '@codemirror/view';
import { defaultKeymap, indentWithTab } from '@codemirror/commands';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { tags } from '@lezer/highlight';
import { yCollab, ySyncAnnotation, yUndoManagerKeymap } from 'y-codemirror.next';
import * as Y from 'yjs';
import type { Awareness } from 'y-protocols/awareness';
import { Button } from '@cenacle/ui/components/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@cenacle/ui/components/tooltip';
import { CANVAS_MAX } from './canvas-shared';

export interface CanvasEditorHandle {
  /** Inserts text at the cursor (or the end), as a paragraph of its own. */
  insert(text: string): void;
  /** The selected passage, if any. */
  selection(): { from: number; to: number; text: string } | null;
  /** Selects a passage and brings it into view. */
  select(from: number, to: number): void;
  focus(): void;
}

export interface CommentMark {
  id: string;
  from: number;
  to: number;
}

const setMarks = StateEffect.define<CommentMark[]>();

/** The passages with open comments, kept in place as the text changes. */
const commentMarks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    marks = marks.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setMarks)) continue;
      const ranges: Range<Decoration>[] = [];
      const len = tr.state.doc.length;
      for (const m of [...e.value].sort((a, b) => a.from - b.from)) {
        const from = Math.min(m.from, len);
        const to = Math.min(m.to, len);
        if (to > from) {
          ranges.push(
            Decoration.mark({
              class: 'cm-comment-mark',
              attributes: { 'data-comment': m.id },
            }).range(from, to),
          );
        }
      }
      marks = Decoration.set(ranges, true);
    }
    return marks;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const highlight = HighlightStyle.define([
  { tag: tags.heading1, fontWeight: '600', fontSize: '1.375em' },
  { tag: tags.heading2, fontWeight: '600', fontSize: '1.2em' },
  { tag: [tags.heading3, tags.heading4, tags.heading5, tags.heading6], fontWeight: '600' },
  { tag: tags.strong, fontWeight: '600' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: [tags.link, tags.url], color: 'var(--primary)', textDecoration: 'underline' },
  { tag: tags.monospace, fontFamily: 'var(--font-mono)', fontSize: '0.9em' },
  { tag: tags.quote, color: 'var(--muted-foreground)', fontStyle: 'italic' },
  {
    tag: [tags.processingInstruction, tags.meta, tags.contentSeparator],
    color: 'var(--muted-foreground)',
  },
]);

const theme = EditorView.theme({
  '&': {
    minHeight: '60vh',
    border: '1px solid var(--input)',
    borderRadius: 'var(--radius-lg, 0.5rem)',
    background: 'var(--background)',
    color: 'var(--foreground)',
    fontSize: '0.9375rem',
  },
  '&.cm-focused': {
    outline: 'none',
    borderColor: 'var(--ring)',
    boxShadow: '0 0 0 3px color-mix(in oklab, var(--ring) 50%, transparent)',
  },
  '.cm-content': {
    padding: '1rem',
    lineHeight: '1.65',
    fontFamily: 'inherit',
    caretColor: 'var(--foreground)',
  },
  '.cm-scroller': { fontFamily: 'inherit' },
  '.cm-placeholder': { color: 'var(--muted-foreground)' },
  // Brass, as for selection: red is kept for one's mentions and errors.
  '.cm-comment-mark': {
    backgroundColor: 'color-mix(in oklab, var(--primary) 14%, transparent)',
    borderBottom: '2px solid color-mix(in oklab, var(--primary) 60%, transparent)',
  },
  // Names stay shown (dark ink on the light cursor colours: >= 4.5:1).
  '.cm-ySelectionInfo': {
    fontFamily: 'inherit',
    fontSize: '0.75rem',
    color: '#16201d',
    opacity: '1',
    borderRadius: '3px',
  },
});

/** Wraps the selection in a marker (**, _, `), or takes it off. */
function wrap(view: EditorView, marker: string) {
  const { state } = view;
  view.dispatch(
    state.changeByRange((range) => {
      const before = state.sliceDoc(range.from - marker.length, range.from);
      const after = state.sliceDoc(range.to, range.to + marker.length);
      if (before === marker && after === marker) {
        return {
          changes: [
            { from: range.from - marker.length, to: range.from },
            { from: range.to, to: range.to + marker.length },
          ],
          range: EditorSelection.range(range.from - marker.length, range.to - marker.length),
        };
      }
      return {
        changes: [
          { from: range.from, insert: marker },
          { from: range.to, insert: marker },
        ],
        range: EditorSelection.range(range.from + marker.length, range.to + marker.length),
      };
    }),
  );
  view.focus();
}

const LINE_PREFIX = /^(#{1,6} |> |- \[[ x]\] |[-*+] |\d+\. )/;

/** Gives the selected lines a prefix (# , - , 1. , - [ ] , > ), or takes it off. */
function prefixLines(view: EditorView, prefix: string, numbered = false) {
  const { state } = view;
  const changes: ChangeSpec[] = [];
  const seen = new Set<number>();
  let n = 1;
  for (const range of state.selection.ranges) {
    for (let pos = range.from; pos <= range.to;) {
      const line = state.doc.lineAt(pos);
      if (!seen.has(line.number)) {
        seen.add(line.number);
        const current = LINE_PREFIX.exec(line.text)?.[0] ?? '';
        const wanted = numbered ? `${n++}. ` : prefix;
        const same = numbered ? /^\d+\. $/.test(current) : current === prefix;
        changes.push({
          from: line.from,
          to: line.from + current.length,
          insert: same ? '' : wanted,
        });
      }
      pos = line.to + 1;
    }
  }
  view.dispatch({ changes });
  view.focus();
}

function link(view: EditorView) {
  const { state } = view;
  view.dispatch(
    state.changeByRange((range) => {
      const label = state.sliceDoc(range.from, range.to) || 'link';
      const text = `[${label}](https://)`;
      const urlAt = range.from + label.length + 3;
      return {
        changes: { from: range.from, to: range.to, insert: text },
        range: EditorSelection.range(urlAt, urlAt + 8),
      };
    }),
  );
  view.focus();
}

function table(view: EditorView, header: string) {
  const { state } = view;
  const line = state.doc.lineAt(state.selection.main.head);
  const lead = line.text.trim() ? '\n\n' : '';
  const text = `${lead}| ${header} | ${header} |\n| --- | --- |\n|  |  |\n`;
  view.dispatch({
    changes: { from: line.to, insert: text },
    selection: { anchor: line.to + text.length - 6 },
  });
  view.focus();
}

/** A paragraph of its own at the cursor, as AI drafts are inserted. */
function insertParagraph(view: EditorView, text: string) {
  const { state } = view;
  const at =
    view.hasFocus || state.selection.main.head > 0 ? state.selection.main.to : state.doc.length;
  const before = state.sliceDoc(0, at);
  const after = state.sliceDoc(at);
  const lead = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const trail = !after || after.startsWith('\n') ? '' : '\n\n';
  const insert = lead + text.trim() + trail;
  view.dispatch({
    changes: { from: at, insert },
    selection: { anchor: at + insert.length },
    scrollIntoView: true,
  });
  view.focus();
}

interface Props {
  ytext: Y.Text;
  awareness: Awareness;
  readOnly: boolean;
  marks: CommentMark[];
  labelledBy?: string;
  describedBy?: string;
}

export const CanvasEditor = forwardRef<CanvasEditorHandle, Props>(function CanvasEditor(
  { ytext, awareness, readOnly, marks, describedBy },
  ref,
) {
  const { t } = useTranslation();
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);

  useEffect(() => {
    const undo = new Y.UndoManager(ytext);
    // People stop at the limit; others' changes always come through.
    const limit = EditorState.transactionFilter.of((tr) =>
      tr.docChanged &&
      !tr.annotation(ySyncAnnotation) &&
      tr.newDoc.length > CANVAS_MAX &&
      tr.newDoc.length > tr.startState.doc.length
        ? []
        : tr,
    );
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: ytext.toString(),
        extensions: [
          keymap.of([
            ...yUndoManagerKeymap,
            { key: 'Mod-b', run: (ed) => (wrap(ed, '**'), true) },
            { key: 'Mod-i', run: (ed) => (wrap(ed, '_'), true) },
            { key: 'Mod-k', run: (ed) => (link(ed), true) },
            indentWithTab,
            ...defaultKeymap,
          ]),
          markdown({ base: markdownLanguage }),
          syntaxHighlighting(highlight),
          EditorView.lineWrapping,
          placeholderExt(t('collab.canvas.placeholder')),
          EditorView.contentAttributes.of({
            'aria-label': t('collab.canvas.text'),
            ...(describedBy ? { 'aria-describedby': describedBy } : {}),
          }),
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
          limit,
          commentMarks,
          theme,
          yCollab(ytext, awareness, { undoManager: undo }),
        ],
      }),
    });
    view.current = v;
    // Choosing Edit opens the editor: the text takes the focus.
    if (!readOnly) v.focus();
    return () => {
      v.destroy();
      undo.destroy();
      view.current = null;
    };
    // The editor is made once per document; read-only changes remake it.
  }, [ytext, awareness, readOnly, describedBy, t]);

  useEffect(() => {
    view.current?.dispatch({ effects: setMarks.of(marks) });
  }, [marks]);

  useImperativeHandle(
    ref,
    () => ({
      insert(text) {
        if (view.current) insertParagraph(view.current, text);
      },
      selection() {
        const v = view.current;
        if (!v) return null;
        const { from, to } = v.state.selection.main;
        return from === to ? null : { from, to, text: v.state.sliceDoc(from, to) };
      },
      select(from, to) {
        const v = view.current;
        if (!v) return;
        const len = v.state.doc.length;
        v.dispatch({
          selection: { anchor: Math.min(from, len), head: Math.min(to, len) },
          scrollIntoView: true,
        });
        v.focus();
      },
      focus() {
        view.current?.focus();
      },
    }),
    [],
  );

  const tools: { label: string; icon: LucideIcon; keys?: string; run: (v: EditorView) => void }[] =
    [
      { label: t('collab.format.heading'), icon: Heading2Icon, run: (v) => prefixLines(v, '## ') },
      { label: t('collab.format.bold'), icon: BoldIcon, keys: 'Ctrl+B', run: (v) => wrap(v, '**') },
      {
        label: t('collab.format.italic'),
        icon: ItalicIcon,
        keys: 'Ctrl+I',
        run: (v) => wrap(v, '_'),
      },
      { label: t('collab.format.bullets'), icon: ListIcon, run: (v) => prefixLines(v, '- ') },
      {
        label: t('collab.format.numbers'),
        icon: ListOrderedIcon,
        run: (v) => prefixLines(v, '1. ', true),
      },
      {
        label: t('collab.format.checklist'),
        icon: ListChecksIcon,
        run: (v) => prefixLines(v, '- [ ] '),
      },
      { label: t('collab.format.quote'), icon: TextQuoteIcon, run: (v) => prefixLines(v, '> ') },
      { label: t('collab.format.code'), icon: CodeIcon, run: (v) => wrap(v, '`') },
      { label: t('collab.format.link'), icon: LinkIcon, keys: 'Ctrl+K', run: link },
      {
        label: t('collab.format.table'),
        icon: TableIcon,
        run: (v) => table(v, t('collab.format.column')),
      },
    ];

  return (
    <div className="flex flex-col gap-2">
      {!readOnly && (
        <div
          role="toolbar"
          aria-label={t('collab.format.toolbar')}
          className="flex flex-wrap gap-0.5 rounded-lg border border-border bg-muted/40 p-1"
        >
          {tools.map(({ label, icon: Icon, keys, run }) => (
            <Tooltip key={label}>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={label}
                    aria-keyshortcuts={keys?.replace('Ctrl', 'Control')}
                    // The editor keeps its selection while the toolbar is used.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => view.current && run(view.current)}
                  />
                }
              >
                <Icon strokeWidth={1.75} />
              </TooltipTrigger>
              <TooltipContent>{keys ? `${label} (${keys})` : label}</TooltipContent>
            </Tooltip>
          ))}
        </div>
      )}
      <div ref={host} data-testid="canvas-editor" />
    </div>
  );
});

export default CanvasEditor;
