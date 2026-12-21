// Rename a symbol across files (page code, loaded with the editor). lsp-client's own
// rename only edits files that have an editor and only reads `changes`; the Code tab
// shows one file at a time, so (spec ruling 8) the open file gets the edit in its
// buffer and every other file is edited and written right away, after a confirm.
import { LSPPlugin } from '@codemirror/lsp-client';
import { EditorView, showDialog, type Command } from '@codemirror/view';
import { z } from 'zod';
import { pathKey } from '../../../shared/harness/paths';
import { uriToPath } from './catalog';
import { docOf, HarnessWorkspace } from './harnessWorkspace';
import type { RenameRead } from './renameRead';

export interface RenameDeps {
  /** The current text of a file that is not open, or why it cannot be edited. */
  readFile(path: string): Promise<RenameRead>;
  /** Writes through the Code tab's save path (containment check included). */
  writeFile(path: string, text: string): Promise<void>;
  /** Asked when more than one file changes; `files` counts them all. */
  confirm(files: number): Promise<boolean>;
}

export interface RenameHost extends RenameDeps {
  /** Another editor holds text for `path` that is not on disk yet. */
  hasUnsaved(path: string): boolean;
}

const PosSchema = z.object({ line: z.number(), character: z.number() });
const TextEditSchema = z.object({
  range: z.object({ start: PosSchema, end: PosSchema }),
  newText: z.string(),
});
export type LspTextEdit = z.infer<typeof TextEditSchema>;
const TextDocumentEditSchema = z.object({
  textDocument: z.object({ uri: z.string() }),
  edits: z.array(TextEditSchema),
});
const FileOperationSchema = z.object({
  kind: z.enum(['create', 'rename', 'delete']),
});
const WorkspaceEditSchema = z
  .object({
    changes: z.record(z.string(), z.array(TextEditSchema)).optional(),
    documentChanges: z.array(z.unknown()).optional(),
  })
  .nullable();

/** Offsets where each line starts; a line ends at \n, \r\n or \r, as LSP counts them. */
function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13 && text.charCodeAt(i + 1) === 10) i++;
    if (c === 10 || c === 13) starts.push(i + 1);
  }
  return starts;
}

/** Applies LSP text edits to `text`, last first, so earlier positions stay valid. */
export function applyTextEdits(text: string, edits: LspTextEdit[]): string {
  const starts = lineStarts(text);
  const offset = (p: { line: number; character: number }): number => {
    if (p.line >= starts.length) return text.length;
    return Math.min(text.length, (starts[p.line] ?? 0) + p.character);
  };
  const ordered = edits
    .map((e, i) => ({
      from: offset(e.range.start),
      to: offset(e.range.end),
      e,
      i,
    }))
    .sort((a, b) => b.from - a.from || b.i - a.i);
  let out = text;
  for (const { from, to, e } of ordered)
    out = out.slice(0, from) + e.newText + out.slice(to);
  return out;
}

interface FileEdits {
  path: string;
  uri: string;
  edits: LspTextEdit[];
}

/** The edits of a WorkspaceEdit by file (its pathKey). Throws when it holds more than text edits:
 *  applying a part of a rename would leave the project broken. */
function editsByFile(raw: unknown): Map<string, FileEdits> {
  const parsed = WorkspaceEditSchema.safeParse(raw);
  if (!parsed.success) {
    console.error(
      'Rename: the server sent a malformed edit',
      parsed.error.message,
    );
    throw new Error(
      'The language server sent an edit this editor cannot read.',
    );
  }
  const out = new Map<string, FileEdits>();
  const add = (uri: string, edits: LspTextEdit[]): void => {
    if (edits.length === 0) return;
    const path = uriToPath(uri);
    const known = out.get(pathKey(path));
    if (known) known.edits.push(...edits);
    else out.set(pathKey(path), { path, uri, edits: [...edits] });
  };
  const edit = parsed.data;
  if (edit === null) return out;
  if (edit.documentChanges !== undefined) {
    for (const item of edit.documentChanges) {
      if (FileOperationSchema.safeParse(item).success)
        throw new Error(
          'This rename also creates, moves or deletes files, which this editor cannot do. Nothing was renamed.',
        );
      const r = TextDocumentEditSchema.safeParse(item);
      if (!r.success) {
        console.error('Rename: malformed document edit', r.error.message);
        throw new Error(
          'The language server sent an edit this editor cannot read. Nothing was renamed.',
        );
      }
      add(r.data.textDocument.uri, r.data.edits);
    }
  } else {
    for (const [uri, edits] of Object.entries(edit.changes ?? {}))
      add(uri, edits);
  }
  return out;
}

const nameOf = (path: string): string =>
  path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);

/** What a write that failed midway leaves behind. Files that share a name show their path. */
function halfDone(o: {
  failed: string;
  why: string;
  written: string[];
  left: string[];
  /** The open file, when it got the new name in its buffer. */
  own: string | null;
}): string {
  const names = [o.failed, ...o.written, ...o.left].map(nameOf);
  const label = (p: string): string =>
    names.filter((n) => n === nameOf(p)).length > 1 ? p : nameOf(p);
  const list = (title: string, paths: string[]): string =>
    paths.length === 0 ? '' : ` ${title}: ${paths.map(label).join(', ')}.`;
  return [
    `${label(o.failed)} was not saved: ${o.why.replace(/\.$/, '')}.`,
    list('Renamed', o.written),
    list('Not tried', o.left),
    o.own === null
      ? ''
      : ` ${nameOf(o.own)} has the new name but is not saved.`,
  ].join('');
}

const sameRead = (a: RenameRead, b: RenameRead): boolean =>
  a.kind === 'text'
    ? b.kind === 'text' && a.text === b.text
    : b.kind === 'refused' && a.why === b.why;

/**
 * Renames the symbol at the cursor to `newName`. Resolves with how many files changed
 * and which were written, or null when the user cancelled. Every file is checked before
 * the first change: one that cannot be edited, or is not what the server saw, stops it.
 */
export async function crossFileRename(
  view: EditorView,
  newName: string,
  deps: RenameHost,
): Promise<{ files: number; written: string[] } | null> {
  const plugin = LSPPlugin.get(view);
  const word = view.state.wordAt(view.state.selection.main.head);
  if (!plugin || !word) return null;
  const { client, uri } = plugin;
  if (client.workspace instanceof HarnessWorkspace) client.workspace.use(view);
  client.sync();
  const ownPath = uriToPath(uri);
  const ownDoc = view.state.doc;
  return client.withMapping(async (mapping) => {
    const [raw, ownRead] = await Promise.all([
      client.request('textDocument/rename', {
        newName,
        position: plugin.toPosition(word.from),
        textDocument: { uri },
      }),
      deps.readFile(ownPath),
    ]);
    const byFile = editsByFile(raw);
    const ownKey = pathKey(ownPath);
    const own = byFile.get(ownKey);
    byFile.delete(ownKey);
    const others: { path: string; text: string; edits: LspTextEdit[] }[] = [];
    for (const { path, uri: target, edits } of byFile.values()) {
      const r = await deps.readFile(path);
      if (r.kind === 'refused')
        throw new Error(`${nameOf(path)} ${r.why}. Nothing was renamed.`);
      // Open in another editor (the Code tab under a popup): the edits are positions in
      // that editor's text, and they go into the text on disk.
      const open = client.workspace.getFile(target);
      if (open && !open.doc.eq(docOf(r.text)))
        throw new Error(
          `${nameOf(path)} ${deps.hasUnsaved(path) ? 'has unsaved changes' : 'changed on disk'}. Nothing was renamed.`,
        );
      others.push({ path, text: r.text, edits });
    }
    const files = (own ? 1 : 0) + others.length;
    if (files > 1 && !(await deps.confirm(files))) return null;
    // The question may have been open for a while, and an agent writes files too.
    for (const o of others) {
      const now = await deps.readFile(o.path);
      if (now.kind === 'refused' || now.text !== o.text)
        throw new Error(
          `${nameOf(o.path)} changed on disk. Nothing was renamed.`,
        );
    }
    // This file too. The buffer is compared last, with nothing awaited before the edit:
    // a reload from disk replaces the whole text, and every position in it is lost.
    const ownNow = await deps.readFile(ownPath);
    // A destroyed editor keeps its last text, so the text alone does not tell.
    if (client.workspace.getFile(uri)?.getView(view) !== view)
      throw new Error(
        `${nameOf(ownPath)} was closed or switched before the rename. Nothing was renamed.`,
      );
    if (!sameRead(ownNow, ownRead) || view.state.doc !== ownDoc)
      throw new Error(
        `${nameOf(ownPath)} changed while you were deciding. Nothing was renamed.`,
      );
    if (own) {
      view.dispatch({
        changes: own.edits.map((e) => ({
          from: mapping.mapPosition(uri, e.range.start),
          to: mapping.mapPosition(uri, e.range.end),
          insert: e.newText,
        })),
        userEvent: 'rename',
      });
    }
    const written: string[] = [];
    for (const [i, o] of others.entries()) {
      try {
        await deps.writeFile(o.path, applyTextEdits(o.text, o.edits));
      } catch (e) {
        throw new Error(
          halfDone({
            failed: o.path,
            why: e instanceof Error ? e.message : String(e),
            written,
            left: others.slice(i + 1).map((x) => x.path),
            own: own ? ownPath : null,
          }),
        );
      }
      written.push(o.path);
    }
    return { files, written };
  });
}

/** F2: ask for the new name, then rename across files. */
export function renameCommand(deps: () => RenameHost): Command {
  return (view) => {
    const plugin = LSPPlugin.get(view);
    const word = view.state.wordAt(view.state.selection.main.head);
    if (!plugin || !word || !view.state.facet(EditorView.editable))
      return false;
    const { close, result } = showDialog(view, {
      label: 'New name',
      input: { name: 'name', value: view.state.sliceDoc(word.from, word.to) },
      focus: true,
      submitLabel: 'Rename',
      class: 'cm-lsp-rename-panel',
    });
    void result.then((form) => {
      view.dispatch({ effects: close });
      const input = form?.elements.namedItem('name');
      if (!(input instanceof HTMLInputElement)) return;
      const name = input.value.trim();
      if (name === '') return;
      crossFileRename(view, name, deps()).catch((e: unknown) => {
        // The editor may be gone; the one that shows the file now says it.
        const live = plugin.client.workspace.getFile(plugin.uri)?.getView(view);
        const target = live ? LSPPlugin.get(live) : null;
        if (target) target.reportError('Rename stopped', e);
        else console.warn('Rename stopped', e);
      });
    });
    return true;
  };
}
