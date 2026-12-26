import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from 'react';
import {
  EditorState,
  Compartment,
  RangeSet,
  StateEffect,
  StateField,
  type Extension,
} from '@codemirror/state';
import {
  EditorView,
  closeHoverTooltips,
  hasHoverTooltips,
  keymap,
  lineNumbers,
  highlightActiveLine,
  hoverTooltip,
  runScopeHandlers,
  tooltips,
  Decoration,
  gutter,
  GutterMarker,
  type DecorationSet,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { closeCompletion } from '@codemirror/autocomplete';
import { searchKeymap } from '@codemirror/search';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { markdown } from '@codemirror/lang-markdown';
import {
  defaultHighlightStyle,
  syntaxHighlighting,
} from '@codemirror/language';
import { oneDark } from '@codemirror/theme-one-dark';
import { useTheme } from '../theme/ThemeProvider';
import { v } from '../../harness/ui/theme';
import { grammarFor } from './editorLanguage';
import { languageForPath, type CmLanguage, type EditorPos } from './editorLsp';

export interface CmEditorHandle {
  revealLine(line1: number, focus?: boolean): void;
  /** Select whole lines (1-indexed, inclusive) and scroll them into view. */
  selectLines(startLine1: number, endLine1: number): void;
  /** Insert `text` (may hold several lines) as whole lines above `line1`, as one undoable
   *  change. Programmatic, so it also works when the editor is read-only. */
  insertBefore(line1: number, text: string): void;
  /** Viewport box of a line (null when it is not laid out): where to anchor UI at it. */
  lineBox(line1: number): { top: number; bottom: number; left: number } | null;
  /** The live view (null before mount): where a language server jump lands. */
  view(): EditorView | null;
  /** Close the topmost thing over the text (a completion list, a tooltip, the search
   *  panel, a rename box). False when there is none, so Escape may go further out. */
  dismissPopups(): boolean;
}

/** A non-empty selection: its 1-indexed inclusive line range, its text, and where it sits
 *  on screen (viewport coordinates: top of the first line, bottom of the last). */
export interface CmSelection {
  startLine: number;
  endLine: number;
  text: string;
  top: number;
  bottom: number;
  left: number;
}

export interface CmEditorProps {
  /** Harness appearance may override the Classic workspace theme. */
  appearance?: 'light' | 'dark';
  path: string;
  value: string;
  onChange(next: string): void;
  onSave(): void;
  /** Studio's own LSP hooks (FilePanel). The harness leaves them out: its language server
   *  comes in `extraExtensions` and binds F12 / Shift-F12 / F2 / Cmd-click itself. */
  onDefinition?: (pos: EditorPos) => void;
  onImplementation?: (pos: EditorPos) => void;
  onReferences?: (pos: EditorPos) => void;
  hoverAt?: (pos: EditorPos) => Promise<string | null>;
  readOnly?: boolean;
  /** Called with the selection when it changes, scrolls or resizes; null when empty. */
  onSelectionChange?: (sel: CmSelection | null) => void;
  /** 1-indexed lines drawn with the @ai highlight; may change while the file stays open. */
  markLines?: number[];
  changes?: { added: number[]; removed: number[] } | undefined;
  /** Mod-Shift-A (selection's first line) and the "+" gutter (that line). Omit for no "+" gutter. */
  onAddAiComment?: (line1: number) => void;
  /** More extensions (the language server's, from Task 7). Reconfigured in place when the
   *  array changes; the editor is not rebuilt. Compared by identity: memoize the array
   *  (useMemo), or every render reconfigures it. */
  extraExtensions?: Extension[];
}

const setChanges = StateEffect.define<CmEditorProps['changes']>();
const additions = Decoration.line({ class: 'cm-git-added' });
const deletion = Decoration.line({ class: 'cm-git-removed' });
const trailingDeletion = Decoration.line({ class: 'cm-git-removed-end' });
const changeMarks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    const doc = tr.state.doc;
    for (const effect of tr.effects)
      if (effect.is(setChanges)) {
        const changes = effect.value;
        if (!changes) return Decoration.none;
        return Decoration.set(
          [
            ...changes.added
              .filter((n) => n >= 1 && n <= doc.lines)
              .map((n) => additions.range(doc.line(n).from)),
            ...changes.removed.map((n) =>
              n > doc.lines
                ? trailingDeletion.range(doc.line(doc.lines).from)
                : deletion.range(doc.line(Math.max(1, n)).from),
            ),
          ],
          true,
        );
      }
    return set.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});
const changeTheme = EditorView.theme({
  '.cm-line.cm-git-added': {
    backgroundColor: 'color-mix(in srgb,var(--h-ok) 11%,transparent)',
    boxShadow: 'inset 3px 0 var(--h-ok)',
  },
  '.cm-line.cm-git-removed': { borderTop: '2px solid var(--h-del)' },
  '.cm-line.cm-git-removed-end': { borderBottom: '2px solid var(--h-del)' },
});
const setMarks = StateEffect.define<number[]>();
const setHover = StateEffect.define<number>();

const aiLine = Decoration.line({ class: 'cm-ai-line' });

function marksFor(doc: EditorState['doc'], lines: number[]): DecorationSet {
  const sorted = [...new Set(lines)]
    .filter((n) => n >= 1 && n <= doc.lines)
    .sort((a, b) => a - b);
  return RangeSet.of(sorted.map((n) => aiLine.range(doc.line(n).from)));
}

const aiMarks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    let next = set.map(tr.changes);
    for (const e of tr.effects)
      if (e.is(setMarks)) next = marksFor(tr.state.doc, e.value);
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** The line under the pointer (0 = none), so the "+" shows for the whole line. */
const hoverLine = StateField.define<number>({
  create: () => 0,
  update(n, tr) {
    for (const e of tr.effects) if (e.is(setHover)) return e.value;
    return n;
  },
});

class PlusMarker extends GutterMarker {
  override toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-ai-plus';
    el.textContent = '+';
    el.setAttribute('aria-label', 'Add @ai comment');
    return el;
  }
}
const plus = new PlusMarker();

const aiTheme = EditorView.theme({
  '.cm-ai-line': { backgroundColor: v('accentSoft') },
  '.cm-ai-gutter': { width: '18px' },
  '.cm-ai-gutter .cm-gutterElement': {
    cursor: 'pointer',
    textAlign: 'center',
    color: v('accent'),
  },
});

function langExt(lang: CmLanguage | null) {
  switch (lang) {
    case 'javascript':
      return [javascript({ typescript: true, jsx: true })];
    case 'python':
      return [python()];
    case 'css':
      return [css()];
    case 'html':
      return [html()];
    case 'markdown':
      return [markdown()];
    default:
      return [];
  }
}

/** CM offset → 0-indexed LSP position. */
function posAt(view: EditorView, offset: number): EditorPos {
  const line = view.state.doc.lineAt(offset);
  return { line: line.number - 1, character: offset - line.from };
}

const NO_EXTRA: Extension[] = [];
/** oneDark brings its own token colours; the light theme needs a highlight style too,
 *  or a parsed file shows as plain text. */
const LIGHT_HIGHLIGHT = syntaxHighlighting(defaultHighlightStyle);

export const CodeMirrorFileEditor = forwardRef<CmEditorHandle, CmEditorProps>(
  function CodeMirrorFileEditor(props, ref) {
    const host = useRef<HTMLDivElement>(null);
    const viewRef = useRef<EditorView | null>(null);
    const theme = useRef(new Compartment());
    const language = useRef(new Compartment());
    const extra = useRef(new Compartment());
    /** The extraExtensions the live view holds, so an unchanged array is not re-sent. */
    const extraApplied = useRef<Extension[]>(NO_EXTRA);
    const studio = useTheme();
    const mode = props.appearance ?? studio.mode;
    // Keep the latest callbacks reachable from the (once-built) keymap.
    const cb = useRef(props);
    cb.current = props;

    useImperativeHandle(
      ref,
      () => ({
        revealLine(line1: number, focus = true) {
          const v = viewRef.current;
          if (!v) return;
          const line = v.state.doc.line(
            Math.max(1, Math.min(line1, v.state.doc.lines)),
          );
          v.dispatch({
            selection: { anchor: line.from },
            effects: EditorView.scrollIntoView(
              line.from,
              focus ? { y: 'center' } : { y: 'start', yMargin: 48 },
            ),
          });
          if (focus) v.focus();
        },
        selectLines(startLine1: number, endLine1: number) {
          const v = viewRef.current;
          if (!v) return;
          const last = v.state.doc.lines;
          const a = v.state.doc.line(Math.max(1, Math.min(startLine1, last)));
          const b = v.state.doc.line(Math.max(1, Math.min(endLine1, last)));
          v.dispatch({
            selection: { anchor: a.from, head: b.to },
            effects: EditorView.scrollIntoView(a.from, { y: 'nearest' }),
          });
        },
        lineBox(line1: number) {
          const v = viewRef.current;
          if (!v) return null;
          const line = v.state.doc.line(
            Math.max(1, Math.min(line1, v.state.doc.lines)),
          );
          const c = v.coordsAtPos(line.from);
          return c ? { top: c.top, bottom: c.bottom, left: c.left } : null;
        },
        view: () => viewRef.current,
        dismissPopups() {
          const v = viewRef.current;
          if (!v) return false;
          if (v.dom.querySelector('.cm-tooltip') !== null) {
            closeCompletion(v);
            if (hasHoverTooltips(v.state))
              v.dispatch({ effects: closeHoverTooltips });
            // Whatever closes itself on Escape (signature help has no key of its own).
            if (v.dom.querySelector('.cm-tooltip') !== null)
              runScopeHandlers(
                v,
                new KeyboardEvent('keydown', { key: 'Escape' }),
                'editor',
              );
            if (v.dom.querySelector('.cm-tooltip') === null) return true;
          }
          // Dialogs, the references list and the search panel each have a close button.
          const close = [
            ...v.dom.querySelectorAll<HTMLElement>(
              '.cm-panels button[name="close"], .cm-panels .cm-dialog-close',
            ),
          ].at(-1);
          if (close === undefined) return false;
          close.click();
          v.focus();
          return true;
        },
        insertBefore(line1: number, text: string) {
          const v = viewRef.current;
          if (!v) return;
          const doc = v.state.doc;
          if (line1 > doc.lines) {
            // Past the last line: append on a new line.
            v.dispatch({
              changes: { from: doc.length, insert: `\n${text}` },
              userEvent: 'input',
            });
            return;
          }
          const at = doc.line(Math.max(1, line1)).from;
          v.dispatch({
            changes: { from: at, insert: `${text}\n` },
            userEvent: 'input',
          });
        },
      }),
      [],
    );

    const reportSelection = (v: EditorView): void => {
      const report = cb.current.onSelectionChange;
      if (report === undefined) return;
      const { from, to } = v.state.selection.main;
      if (from === to) {
        report(null);
        return;
      }
      // A selection that ends at the very start of a line does not include that line.
      const endPos =
        to > from && v.state.doc.lineAt(to).from === to ? to - 1 : to;
      const a = v.coordsAtPos(from);
      const b = v.coordsAtPos(endPos, -1) ?? v.coordsAtPos(endPos);
      if (!a || !b) {
        report(null);
        return;
      }
      report({
        startLine: v.state.doc.lineAt(from).number,
        endLine: v.state.doc.lineAt(endPos).number,
        text: v.state.sliceDoc(from, endPos),
        top: a.top,
        bottom: b.bottom,
        left: Math.min(a.left, b.left),
      });
    };

    // Build the view once per file (path change) — value updates dispatched below.
    useEffect(() => {
      if (!host.current) return;
      const posOf = (v: EditorView): EditorPos =>
        posAt(v, v.state.selection.main.head);
      // The hand-picked languages load with the editor; any other grammar loads on demand.
      const fast = langExt(languageForPath(props.path));
      extraApplied.current = props.extraExtensions ?? NO_EXTRA;
      const state = EditorState.create({
        doc: props.value,
        extensions: [
          lineNumbers(),
          changeMarks,
          changeTheme,
          aiMarks,
          hoverLine,
          aiTheme,
          gutter({
            class: 'cm-ai-gutter',
            lineMarker: (view, line) =>
              cb.current.onAddAiComment !== undefined &&
              view.state.field(hoverLine) ===
                view.state.doc.lineAt(line.from).number
                ? plus
                : null,
            lineMarkerChange: (u) =>
              u.transactions.some((t) => t.effects.some((e) => e.is(setHover))),
            initialSpacer: () => plus,
            domEventHandlers: {
              mousedown: (view, line) => {
                const add = cb.current.onAddAiComment;
                if (add === undefined) return false;
                add(view.state.doc.lineAt(line.from).number);
                return true;
              },
            },
          }),
          highlightActiveLine(),
          history(),
          keymap.of([
            {
              key: 'Mod-s',
              preventDefault: true,
              run: () => {
                cb.current.onSave();
                return true;
              },
            },
            {
              key: 'Mod-Shift-a',
              preventDefault: true,
              run: (v) => {
                const add = cb.current.onAddAiComment;
                if (add === undefined) return false;
                add(v.state.doc.lineAt(v.state.selection.main.from).number);
                return true;
              },
            },
            {
              key: 'F12',
              preventDefault: true,
              run: (v) => {
                const f = cb.current.onDefinition;
                if (f === undefined) return false;
                f(posOf(v));
                return true;
              },
            },
            {
              key: 'Mod-F12',
              preventDefault: true,
              run: (v) => {
                const f = cb.current.onImplementation;
                if (f === undefined) return false;
                f(posOf(v));
                return true;
              },
            },
            {
              key: 'Shift-F12',
              preventDefault: true,
              run: (v) => {
                const f = cb.current.onReferences;
                if (f === undefined) return false;
                f(posOf(v));
                return true;
              },
            },
            ...defaultKeymap,
            ...historyKeymap,
            ...searchKeymap,
          ]),
          language.current.of(fast),
          extra.current.of(extraApplied.current),
          hoverTooltip(async (v, pos) => {
            const hoverAt = cb.current.hoverAt;
            if (hoverAt === undefined) return null;
            const text = await hoverAt(posAt(v, pos));
            if (!text) return null;
            return {
              pos,
              create: () => {
                const dom = document.createElement('div');
                dom.className = 'cm-lsp-hover';
                dom.textContent = text;
                dom.style.cssText =
                  'padding:6px 8px;max-width:520px;white-space:pre-wrap;font-family:var(--font-mono);font-size:12px';
                return { dom };
              },
            };
          }),
          // The pane clips popups, so they fit inside it, not just the window:
          // hover docs on the first lines open downwards instead of being cut off.
          tooltips({
            tooltipSpace: (v) =>
              (host.current ?? v.scrollDOM).getBoundingClientRect(),
          }),
          theme.current.of(mode === 'dark' ? oneDark : LIGHT_HIGHLIGHT),
          EditorView.editable.of(!props.readOnly),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) cb.current.onChange(u.state.doc.toString());
            if (
              u.selectionSet ||
              u.docChanged ||
              u.viewportChanged ||
              u.geometryChanged
            )
              reportSelection(u.view);
          }),
          EditorView.domEventHandlers({
            scroll: (_e, v) => {
              reportSelection(v);
            },
          }),
          EditorView.domEventHandlers({
            mousemove: (e, v) => {
              if (cb.current.onAddAiComment === undefined) return;
              const block = v.lineBlockAtHeight(e.clientY - v.documentTop);
              const n = v.state.doc.lineAt(block.from).number;
              if (v.state.field(hoverLine) !== n)
                v.dispatch({ effects: setHover.of(n) });
            },
            mouseleave: (_e, v) => {
              if (v.state.field(hoverLine) !== 0)
                v.dispatch({ effects: setHover.of(0) });
            },
          }),
        ],
      });
      const view = new EditorView({ state, parent: host.current });
      viewRef.current = view;
      view.dispatch({ effects: setMarks.of(cb.current.markLines ?? []) });
      let live = true;
      const grammar = fast.length === 0 ? grammarFor(props.path) : null;
      if (grammar !== null)
        grammar.load().then(
          (support) => {
            if (live)
              view.dispatch({
                effects: language.current.reconfigure(support),
              });
          },
          (e: unknown) => {
            // No highlighting is the only cost; the file still opens and edits.
            console.error('Could not load the grammar for', props.path, e);
          },
        );
      return () => {
        live = false;
        view.destroy();
        viewRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps -- rebuild only on file switch
    }, [props.path]);

    // External value change (reload) → replace the doc when it diverges.
    useEffect(() => {
      const v = viewRef.current;
      if (v && props.value !== v.state.doc.toString()) {
        v.dispatch({
          changes: { from: 0, to: v.state.doc.length, insert: props.value },
        });
      }
    }, [props.value]);

    useEffect(() => {
      viewRef.current?.dispatch({ effects: setChanges.of(props.changes) });
    }, [props.path, props.changes]);
    // The @ai highlight follows the scan; a new array each scan, so compare by content.
    const marksKey = (props.markLines ?? []).join(',');
    useEffect(() => {
      viewRef.current?.dispatch({
        effects: setMarks.of(props.markLines ?? []),
      });
    }, [marksKey, props.path]);

    // New language-server extensions without rebuilding the view.
    const nextExtra = props.extraExtensions ?? NO_EXTRA;
    useEffect(() => {
      const v = viewRef.current;
      if (!v || extraApplied.current === nextExtra) return;
      extraApplied.current = nextExtra;
      v.dispatch({ effects: extra.current.reconfigure(nextExtra) });
    }, [nextExtra]);

    // Theme toggle without rebuilding the view.
    useEffect(() => {
      viewRef.current?.dispatch({
        effects: theme.current.reconfigure(
          mode === 'dark' ? oneDark : LIGHT_HIGHLIGHT,
        ),
      });
    }, [mode]);

    return (
      <div
        ref={host}
        data-id="code-editor"
        data-appearance={props.appearance}
        style={{ flex: 1, minHeight: 0, overflow: 'auto' }}
      />
    );
  },
);
