// The Code tab: files on the left (changed in this session, or the whole tree), the
// editor on the right. Selecting lines shows a small bar; Explain / Ask put a prompt
// into the composer and switch to Chat, and the user presses the normal Send.
import React from 'react';
import { Button, Input, Pressable } from 'ugly-app/client';
import { native } from 'ugly-app/native';
import type { EditorView } from '@codemirror/view';
import type {
  CmEditorHandle,
  CmSelection,
} from '../../studio/components/CodeMirrorFileEditor';
import type { AiOpener } from '../../../shared/harness/aiComments';
import type { AiScan } from '../../../shared/harness/aiCommentSchemas';
import { samePath } from '../../../shared/harness/paths';
import { isInside, type Asset } from '../assets/sessionAssets';
import {
  codeEmptyText,
  codeListNote,
  type WorkState,
} from './sessionWorkModel';
import { opensReadOnly } from '../lsp/catalog';
import { renameRead, type RenameRead } from '../lsp/renameRead';
import { useEditorLsp } from '../lsp/useEditorLsp';
import { resolveInside } from '../native/containment';
import { mediaKindForPath } from '../native/mediaKind';
import { openInStudioTab } from '../native/openInStudio';
import { RELOAD_FAILED, shouldApplyReload } from '../native/reloadDecision';
import {
  nativeCodeFs,
  readViewOnlyFile,
  type CodeFileResult,
} from '../native/readCodeFile';
import { LOCKED_NOTE } from '../native/textDecode';
import { useRouter } from '../../router';
import { AiCommentInput } from './AiCommentInput';
import { AiCountChip } from './AiCountChip';
import type { AiCommentsApi } from './aiCommentsApi';
import { selectionPrompt } from './askAboutSelection';
import { codeInsertPlan } from './codeInsertPlan';
import { CodeTree } from './CodeTree';
import { ConfirmPopup } from './ConfirmPopup';
import { useOpenFilePopup } from './FileLink';
import { isMarkdownPath, preferMarkdownPreview } from './fileViewMode';
import { LazyFileEditor } from './LazyFileEditor';
import { LspStatusChip } from './LspStatusChip';
import { MediaViewer } from './MediaViewer';
import { Markdown } from './Markdown';
import { MarkdownFileEditor } from './MarkdownFileEditor';
import { localFileSource, type FileSource } from './sources';
import { MONO, SANS, themeVars, useHarnessMode, v } from './theme';

const BAR_H = 46;
const BAR_GAP = 6;
const INPUT_W = 380;

/** What the Code view needs of the session's @ai comments (scan, refresh, and the in-memory insert record). */
export interface CodeViewAi {
  api: AiCommentsApi;
  scan: AiScan | null;
  refresh(): void;
  noteInserted(path: string, body: string): void;
}

interface Compose {
  startLine: number;
  endLine: number;
  top: number;
  left: number;
  askOpener: boolean;
}

type Loaded = { kind: 'loading' } | CodeFileResult;

/** Edit and Save exist only for an editable text file in a view that is not read-only. */
export function canEditFile(readOnly: boolean, loaded: Loaded): boolean {
  return !readOnly && loaded.kind === 'text' && loaded.editable;
}

/** What a typed comment does: a read-only view or a locked file only ever asks Claude. */
export function commentPlan(
  readOnly: boolean,
  loaded: Loaded,
  ...args: Parameters<typeof codeInsertPlan>
): ReturnType<typeof codeInsertPlan> {
  return canEditFile(readOnly, loaded)
    ? codeInsertPlan(...args)
    : { kind: 'ask' };
}

function relTo(path: string, cwd: string): string {
  const root = cwd.replace(/\/+$/, '');
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
}

const pill = (on: boolean): React.CSSProperties => ({
  height: 30,
  padding: '0 12px',
  borderRadius: 6,
  border: `1px solid ${on ? v('accent') : v('line')}`,
  background: on ? v('accentSoft') : v('surface'),
  color: on ? v('accent') : v('text'),
  fontSize: 13,
  fontWeight: 500,
  display: 'flex',
  alignItems: 'center',
  whiteSpace: 'nowrap',
});

/** A path on one line. When it is too long the folder is cut, never the file
 *  name: a list of repos has many long paths that start the same. */
function FilePath({ path }: { path: string }): React.ReactElement {
  const cut = path.lastIndexOf('/') + 1;
  const line: React.CSSProperties = {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  };
  return (
    <span title={path} style={{ flex: 1, minWidth: 0, display: 'flex' }}>
      {cut > 0 && (
        <span style={{ ...line, flex: '0 1000 auto' }}>
          {path.slice(0, cut)}
        </span>
      )}
      <span style={{ ...line, flex: '0 1 auto' }}>{path.slice(cut)}</span>
    </span>
  );
}

export function CodeView({
  repository = false,
  cwd,
  assets,
  work = null,
  compact,
  active,
  onAsk,
  ai,
  openAt,
  files = localFileSource,
  readOnly: policy = false,
  review,
}: {
  cwd: string;
  assets: Asset[];
  repository?: boolean;
  /** Everything the session changed; undefined while it is looked up. */
  work?: WorkState;
  compact: boolean;
  /** False while the Code tab is hidden: polling and key listeners pause. */
  active: boolean;
  /** Receives the finished prompt; the page switches to Chat and fills the composer. */
  onAsk: (prompt: string) => void;
  /** The session's @ai comments; absent means no @ai actions. */
  ai?: CodeViewAi;
  /** Open this file at this line (the @ai tray's "open"); a new `nonce` repeats the request. */
  openAt?: {
    path: string;
    line: number;
    nonce: number;
    revealSource?: boolean;
  };
  /** Where the tree and file text come from; defaults to this computer. */
  files?: FileSource;
  /** Git permits local Markdown edits only. Remote sources are always read-only. */
  readOnly?: boolean | 'exceptMarkdown';
  review?: {
    path: string;
    changes: { added: number[]; removed: number[] };
    onDirty: (dirty: boolean) => void;
    onSave: () => void;
    onNavigate: (path: string) => void;
  };
}): React.ReactElement {
  const mode = useHarnessMode();
  const router = useRouter();
  const popupFor = useOpenFilePopup(cwd);
  const [scope, setScope] = React.useState<'changed' | 'all'>(
    repository ? 'all' : 'changed',
  );
  const [selected, setSelected] = React.useState<string | null>(null);
  const selectedRef = React.useRef(selected);
  selectedRef.current = selected;
  /** The open file is a jump target outside the folder (or in node_modules): view only. */
  const [external, setExternal] = React.useState(false);
  const externalRef = React.useRef(external);
  externalRef.current = external;
  const [loaded, setLoaded] = React.useState<Loaded>({ kind: 'loading' });
  /** The file `loaded` belongs to; null while a new file loads. */
  const loadedPathRef = React.useRef<string | null>(null);
  /** The user picked Read for this file. Edit is the default when the file can be edited. */
  const [readChosen, setReadChosen] = React.useState(false);
  const readOnly =
    files !== localFileSource ||
    policy === true ||
    (policy === 'exceptMarkdown' && !(selected && isMarkdownPath(selected)));
  const [raw, setRaw] = React.useState(false);
  const edit = !readChosen && canEditFile(readOnly, loaded);
  /** A markdown file shown rendered (the chat's renderer) instead of in the editor. */
  const [preview, setPreview] = React.useState(false);
  const [dirty, setDirty] = React.useState<string | null>(null);
  const [listOpen, setListOpen] = React.useState(true);
  const [sel, setSel] = React.useState<CmSelection | null>(null);
  const [dismissed, setDismissed] = React.useState('');
  const [question, setQuestion] = React.useState('');
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const [compose, setCompose] = React.useState<Compose | null>(null);
  const [composeError, setComposeError] = React.useState<string | null>(null);
  const [saveNote, setSaveNote] = React.useState(false);
  // An inserted comment waiting for a save: noted (and the scan refreshed) once it is on disk.
  const pendingNote = React.useRef<{
    path: string;
    body: string;
    saveNow: boolean;
  } | null>(null);
  const aiRef = React.useRef(ai);
  aiRef.current = ai;
  const editorRef = React.useRef<CmEditorHandle | null>(null);
  /** The file the mounted editor was built for. */
  const editorPathRef = React.useRef<string | null>(null);
  /** Bumps when the editor mounts: it loads on demand, so it can arrive after the text. */
  const [editorEpoch, setEditorEpoch] = React.useState(0);
  const setEditor = React.useCallback((h: CmEditorHandle | null) => {
    editorRef.current = h;
    editorPathRef.current = h === null ? null : selectedRef.current;
    if (h !== null) setEditorEpoch((n) => n + 1);
  }, []);
  const paneRef = React.useRef<HTMLDivElement>(null);
  const activeRef = React.useRef(active);
  activeRef.current = active;

  const changed = React.useMemo(
    () => assets.filter((a) => isInside(a.path, cwd)),
    [assets, cwd],
  );
  const hasDirty =
    dirty !== null && loaded.kind === 'text' && dirty !== loaded.text;

  React.useLayoutEffect(() => {
    review?.onDirty(hasDirty);
  }, [hasDirty, review?.onDirty]);
  React.useEffect(() => {
    if (selected !== null) review?.onNavigate(selected);
  }, [selected]);
  // Latest values for async callbacks: a disk check resolves after the user may have typed.
  const hasDirtyRef = React.useRef(hasDirty);
  hasDirtyRef.current = hasDirty;
  const mtimeRef = React.useRef<number | null>(null);
  mtimeRef.current = loaded.kind === 'text' ? loaded.mtime : null;
  const [diskChanged, setDiskChanged] = React.useState(false);
  // The disk mtime the user chose to keep their edits over; a newer change flags again.
  const keptMtimeRef = React.useRef<number | null>(null);

  /** A jump target outside the folder is read without the folder check, and never edited. */
  const readSelected = React.useCallback(
    (path: string): Promise<CodeFileResult> =>
      externalRef.current
        ? readViewOnlyFile(nativeCodeFs, path)
        : files.read(path, cwd),
    [files, cwd],
  );

  const aiCounts = React.useMemo(() => {
    const m = new Map<string, number>();
    for (const c of ai?.scan?.comments ?? [])
      m.set(c.absPath, (m.get(c.absPath) ?? 0) + 1);
    return m;
  }, [ai?.scan]);
  // Highlights come from the saved file; while the buffer has edits the lines may have moved.
  const markLines = React.useMemo(() => {
    if (selected === null || hasDirty) return [];
    const out: number[] = [];
    for (const c of ai?.scan?.comments ?? [])
      if (c.absPath === selected)
        for (let n = c.line; n <= c.endLine; n++) out.push(n);
    return out;
  }, [ai?.scan, selected, hasDirty]);

  /** Stat the open file; reload it into a clean buffer, or flag a notice when the buffer has edits. */
  const checkDisk = React.useCallback(
    async (path: string): Promise<void> => {
      try {
        const known = mtimeRef.current;
        const st = await native.fs.stat(path);
        const changedOnDisk =
          known !== null &&
          st.mtimeMs !== known &&
          !(hasDirtyRef.current && st.mtimeMs === keptMtimeRef.current);
        const first = shouldApplyReload({
          dirtyNow: hasDirtyRef.current,
          selectedNow: selectedRef.current,
          requestedPath: path,
          diskChanged: changedOnDisk,
        });
        if (first === 'flag') {
          setDiskChanged(true);
          return;
        }
        if (first !== 'apply') return;
        const r = await readSelected(path);
        // The read took time too: decide again with the state of now.
        const second = shouldApplyReload({
          dirtyNow: hasDirtyRef.current,
          selectedNow: selectedRef.current,
          requestedPath: path,
          diskChanged: true,
        });
        if (second === 'apply') {
          setLoaded(r);
          setDirty(null);
          setDiskChanged(false);
        } else if (second === 'flag') setDiskChanged(true);
      } catch {
        /* file gone or unreadable: leave the buffer alone */
      }
    },
    [readSelected],
  );

  const reloadFromDisk = (): void => {
    const path = selectedRef.current;
    if (path === null) return;
    readSelected(path)
      .then((r) => {
        if (selectedRef.current !== path) return;
        // Gone, or no longer text: there is nothing to put in place of the edits.
        if (r.kind !== 'text') {
          setSaveError(RELOAD_FAILED);
          return;
        }
        keptMtimeRef.current = null;
        setSaveError(null);
        setLoaded(r);
        setDirty(null);
        setDiskChanged(false);
      })
      .catch((e: unknown) => {
        console.error('Reload from disk failed', e);
      });
  };
  const keepMine = (): void => {
    const path = selectedRef.current;
    if (path === null) return;
    native.fs
      .stat(path)
      .then((st) => {
        keptMtimeRef.current = st.mtimeMs;
        setDiskChanged(false);
      })
      .catch((e: unknown) => {
        console.error('Keep mine failed', e);
      });
  };

  React.useEffect(() => {
    if (selected === null) return;
    let alive = true;
    loadedPathRef.current = null;
    setLoaded({ kind: 'loading' });
    setDirty(null);
    setSel(null);
    setSaveError(null);
    setDiskChanged(false);
    keptMtimeRef.current = null;
    setCompose(null);
    setSaveNote(false);
    pendingNote.current = null;
    // Images, video and audio are shown by the media viewer, not read as text (svg keeps a Source view).
    const m = mediaKindForPath(selected);
    if (m !== null && !selected.toLowerCase().endsWith('.svg')) return;
    void readSelected(selected).then((r) => {
      if (!alive) return;
      loadedPathRef.current = selected;
      if (isMarkdownPath(selected) && r.kind === 'text')
        setPreview(preferMarkdownPreview(r.text));
      setLoaded(r);
    });
    return () => {
      alive = false;
    };
  }, [selected, external, readSelected]);

  // Resync once when the tab comes back: Claude may have edited the file meanwhile.
  React.useEffect(() => {
    if (files === localFileSource && active && selectedRef.current !== null)
      void checkDisk(selectedRef.current);
  }, [active, checkDisk, files]);

  // Claude edits files while this is open: a clean buffer follows the disk, a dirty one gets a notice.
  React.useEffect(() => {
    if (files !== localFileSource || !active || selected === null) return;
    const id = setInterval(() => {
      void checkDisk(selected);
    }, 2000);
    return () => {
      clearInterval(id);
    };
  }, [active, selected, checkDisk, files]);

  // The tray asked for a file at a line: select it, then reveal once its text is in the editor.
  const revealRef = React.useRef<{ path: string; line: number } | null>(null);
  const chooseRef = React.useRef<(abs: string) => void>(() => undefined);
  React.useEffect(() => {
    if (openAt === undefined) return;
    // A normal selection in the session tree carries an implicit first
    // change line. Only explicit source jumps should leave the rich editor.
    const reveal =
      openAt.revealSource !== false || !isMarkdownPath(openAt.path);
    revealRef.current = reveal
      ? { path: openAt.path, line: openAt.line }
      : null;
    setPreview(false);
    setRaw(reveal);
    chooseRef.current(openAt.path);
  }, [openAt?.nonce]);
  React.useEffect(() => {
    const want = revealRef.current;
    if (want?.path !== selected || loaded.kind !== 'text') return;
    const id = setTimeout(() => {
      const editor = editorRef.current;
      if (editor === null) return; // Still loading; the mount bumps editorEpoch.
      revealRef.current = null;
      editor.revealLine(want.line);
    }, 0);
    return () => {
      clearTimeout(id);
    };
  }, [selected, loaded, openAt?.nonce, editorEpoch]);

  /**
   * Show `abs`, asking first when the buffer has edits. Resolves false when the user
   * kept the current file. `readOnly` (a jump target outside the folder) opens it view only.
   */
  const openFile = (
    abs: string,
    o: { readOnly?: boolean } = {},
  ): Promise<boolean> => {
    const viewOnly = o.readOnly === true;
    if (selected !== null && samePath(abs, selected) && viewOnly === external) {
      if (compact) setListOpen(false);
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const go = (): void => {
        setExternal(viewOnly);
        setReadChosen(false);
        setRaw(
          revealRef.current?.path === abs || pendingView.current?.path === abs,
        );
        setPreview(abs.toLowerCase().endsWith('.svg'));
        setSelected(abs);
        if (compact) setListOpen(false);
        resolve(true);
      };
      if (!hasDirty) {
        go();
        return;
      }
      const popup = router.openPopup(
        <ConfirmPopup
          title="Discard your changes?"
          body="This file has changes you have not saved. Opening another file drops them."
          confirmLabel="Discard"
          onCancel={() => {
            popup.hide();
            resolve(false);
          }}
          onConfirm={() => {
            popup.hide();
            go();
          }}
        />,
        { mode: 'transient' },
      );
    });
  };

  const choose = (abs: string): void => {
    if (!isInside(abs, cwd)) {
      if (compact) setListOpen(false);
      return;
    }
    void openFile(abs);
  };
  chooseRef.current = choose;

  // Go to definition and references: open the target, then hand its view back once mounted.
  const pendingView = React.useRef<{
    path: string;
    resolve: (v: EditorView | null) => void;
  } | null>(null);
  const settleView = (v: EditorView | null): void => {
    const p = pendingView.current;
    pendingView.current = null;
    p?.resolve(v);
  };
  React.useEffect(() => {
    const p = pendingView.current;
    if (p?.path !== selected || loadedPathRef.current !== selected) return;
    if (loaded.kind !== 'text') {
      settleView(null);
      return;
    }
    const view =
      editorPathRef.current === selected
        ? (editorRef.current?.view() ?? null)
        : null;
    if (view !== null) settleView(view);
  }, [selected, loaded, editorEpoch]);

  const openPath = (
    path: string,
    o: { readOnly: boolean },
  ): Promise<EditorView | null> => {
    if (selected !== null && samePath(path, selected))
      return Promise.resolve(editorRef.current?.view() ?? null);
    if (mediaKindForPath(path) !== null) return Promise.resolve(null);
    settleView(null);
    const readOnlyTarget = o.readOnly || opensReadOnly(path, cwd);
    return new Promise((resolve) => {
      pendingView.current = { path, resolve };
      void openFile(path, { readOnly: readOnlyTarget }).then((opened) => {
        if (!opened && pendingView.current?.path === path) settleView(null);
      });
    });
  };

  // Rename across files: the other files are written through the same containment check as Save.
  const renameDeps = {
    readFile: async (path: string): Promise<RenameRead> =>
      renameRead(await files.read(path, cwd)),
    writeFile: async (path: string, text: string): Promise<void> => {
      if ((await resolveInside(path, cwd)) === null)
        throw new Error('It is outside the project, so it was not written.');
      await native.fs.writeFile(path, text);
    },
    confirm: (n: number): Promise<boolean> =>
      new Promise<boolean>((resolve) => {
        const popup = router.openPopup(
          <ConfirmPopup
            title={`Rename in ${n} files?`}
            body="The other files are saved right away."
            confirmLabel="Rename"
            confirmVariant="primary"
            idPrefix="code-rename"
            onCancel={() => {
              popup.hide();
              resolve(false);
            }}
            onConfirm={() => {
              popup.hide();
              resolve(true);
            }}
          />,
          { mode: 'transient' },
        );
      }),
  };

  // Language servers: only for this computer's files in a view that can edit (not the phone).
  const lspEnabled = files === localFileSource && policy === false;
  const lsp = useEditorLsp({
    path: selected !== null && loaded.kind === 'text' ? selected : '',
    sessionRoot: cwd,
    enabled: lspEnabled,
    openPath,
    readFile: async (p) => {
      const r = await readViewOnlyFile(nativeCodeFs, p);
      return r.kind === 'text' ? r.text : null;
    },
    rename: renameDeps,
    hasUnsaved: () => hasDirtyRef.current,
  });

  const write = async (path: string, text: string): Promise<void> => {
    try {
      if ((await resolveInside(path, cwd)) === null)
        throw new Error(
          'This file is a link that leads outside the project, so it was not written.',
        );
      await native.fs.writeFile(path, text);
      const st = await native.fs.stat(path);
      // Another file may be open by now; this one is saved, and that is all.
      if (selectedRef.current === path) {
        setLoaded({ kind: 'text', text, mtime: st.mtimeMs, editable: true });
        // What was typed while the file was written is not in it.
        setDirty((now) => (now === text ? null : now));
        setDiskChanged(false);
        setSaveError(null);
        lsp.didSave(text);
        review?.onSave();
      }
      const note = pendingNote.current;
      if (note !== null && note.path === path) {
        pendingNote.current = null;
        setSaveNote(false);
        aiRef.current?.noteInserted(path, note.body);
        aiRef.current?.refresh();
      }
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
      // A failed save leaves the comment in the buffer; the Save button lives in Edit mode.
      if (pendingNote.current !== null) {
        setReadChosen(false);
        setSaveNote(true);
      }
    }
  };

  const save = async (): Promise<void> => {
    if (
      readOnly ||
      selected === null ||
      loaded.kind !== 'text' ||
      dirty === null ||
      !hasDirty
    )
      return;
    const path = selected;
    const text = dirty;
    let diskMtime: number | null = null;
    try {
      diskMtime = (await native.fs.stat(path)).mtimeMs;
    } catch {
      diskMtime = null;
    }
    if (diskMtime !== null && diskMtime !== loaded.mtime) {
      const popup = router.openPopup(
        <ConfirmPopup
          title="This file changed on disk"
          body="The agent or another program changed it after you opened it. Saving replaces those changes with yours."
          confirmLabel="Overwrite"
          onCancel={() => {
            popup.hide();
          }}
          onConfirm={() => {
            popup.hide();
            void write(path, text);
          }}
        />,
        { mode: 'transient' },
      );
      return;
    }
    await write(path, text);
  };

  const lineTextOf = (startLine: number, endLine: number): string =>
    (loaded.kind === 'text' ? (dirty ?? loaded.text) : '')
      .split('\n')
      .slice(startLine - 1, endLine)
      .join('\n');

  /** Open the input at a line range. Anchor: under the first line, inside the pane. */
  const openCompose = (startLine: number, endLine: number): void => {
    if (ai === undefined || selected === null || loaded.kind !== 'text') return;
    const pane = paneRef.current?.getBoundingClientRect();
    const box = editorRef.current?.lineBox(startLine) ?? null;
    if (!pane || !box) return;
    const text = dirty ?? loaded.text;
    const askOpener =
      commentPlan(readOnly, loaded, selected, text, startLine, endLine, 'x')
        .kind === 'pick';
    const top = Math.max(
      0,
      Math.min(box.bottom - pane.top + BAR_GAP, pane.height - 120),
    );
    const left = Math.max(
      8,
      Math.min(box.left - pane.left, pane.width - INPUT_W - 8),
    );
    setComposeError(null);
    setCompose({ startLine, endLine, top, left, askOpener });
  };

  const addAt = (line: number): void => {
    // A selection that starts on this line brings its whole range.
    const end = sel !== null && sel.startLine === line ? sel.endLine : line;
    openCompose(line, end);
  };

  const submitCompose = (typed: string, opener?: AiOpener): void => {
    if (compose === null || selected === null || loaded.kind !== 'text') return;
    const { startLine, endLine } = compose;
    const text = dirty ?? loaded.text;
    // A locked file (CRLF, BOM, outside the folder) never gets an inserted comment.
    const plan = commentPlan(
      readOnly,
      loaded,
      selected,
      text,
      startLine,
      endLine,
      typed,
      opener,
    );
    if (plan.kind === 'ask') {
      onAsk(
        selectionPrompt(
          selected,
          startLine,
          endLine,
          lineTextOf(startLine, endLine),
          typed,
          cwd,
        ),
      );
      setCompose(null);
      return;
    }
    if (plan.kind === 'pick') {
      setCompose({ ...compose, askOpener: true });
      return;
    }
    const wasDirty = hasDirtyRef.current;
    pendingNote.current = {
      path: selected,
      body: plan.body,
      saveNow: !wasDirty,
    };
    editorRef.current?.insertBefore(plan.beforeLine, plan.lines.join('\n'));
    setCompose(null);
    setSel(null);
    if (wasDirty) setSaveNote(true);
  };

  // A comment inserted into a clean buffer is saved as soon as the buffer reports it.
  React.useEffect(() => {
    const p = pendingNote.current;
    if (readOnly || p === null || !p.saveNow || !hasDirty) return;
    p.saveNow = false;
    void save();
  }, [hasDirty]);

  // Mod-Shift-A while the read-only editor (which cannot take focus) shows a selection.
  React.useEffect(() => {
    if (!active || ai === undefined || sel === null) return;
    const line = sel.startLine;
    const onKey = (e: KeyboardEvent): void => {
      if (
        e.defaultPrevented ||
        !(e.metaKey || e.ctrlKey) ||
        !e.shiftKey ||
        e.key.toLowerCase() !== 'a'
      )
        return;
      e.preventDefault();
      addAt(line);
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [active, ai, sel]);

  const ask = (q: string): void => {
    if (sel === null || selected === null) return;
    onAsk(
      selectionPrompt(selected, sel.startLine, sel.endLine, sel.text, q, cwd),
    );
    setQuestion('');
    setDismissed(selKey);
  };

  const selKey =
    sel === null
      ? ''
      : `${selected ?? ''}:${sel.startLine}-${sel.endLine}:${sel.text.length}`;
  const barVisible =
    active && sel !== null && dismissed !== selKey && loaded.kind === 'text';

  // Selecting again after a clear brings the bar back, even for the same lines.
  React.useEffect(() => {
    // Only while shown: a hidden tab loses its coordinates and reports no selection.
    if (active && sel === null) setDismissed('');
  }, [sel, active]);

  // Esc hides the bar wherever focus is (a read-only editor never takes focus).
  React.useEffect(() => {
    if (!barVisible) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setDismissed(selKey);
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [barVisible, selKey]);

  const barStyle = ((): React.CSSProperties => {
    const pane = paneRef.current?.getBoundingClientRect();
    if (sel === null || !pane) return { display: 'none' };
    const width = Math.min(460, pane.width - 16);
    const left = Math.max(
      8,
      Math.min(sel.left - pane.left, pane.width - width - 8),
    );
    const below = sel.bottom - pane.top + BAR_GAP;
    const above = sel.top - pane.top - BAR_H - BAR_GAP;
    const top =
      below + BAR_H <= pane.height
        ? below
        : above >= 0
          ? above
          : Math.max(0, pane.height - BAR_H - 8);
    return { position: 'absolute', top, left, width };
  })();

  const note = codeListNote(work);
  const showList = !compact || listOpen;
  const showEditor = !compact || !listOpen;
  const current = selected === null ? null : relTo(selected, cwd);

  const list = (
    <div
      data-id="code-files"
      style={{
        width: compact ? '100%' : 270,
        flexShrink: 0,
        borderRight: compact ? 'none' : `1px solid ${v('line')}`,
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        background: v('surface'),
      }}
    >
      {!repository && (
        <div
          style={{
            display: 'flex',
            gap: 6,
            padding: 10,
            borderBottom: `1px solid ${v('line')}`,
          }}
        >
          <Pressable
            data-id="code-scope-changed"
            onPress={() => {
              setScope('changed');
            }}
            style={pill(scope === 'changed')}
          >
            Changed in this session
          </Pressable>
          <Pressable
            data-id="code-scope-all"
            onPress={() => {
              setScope('all');
            }}
            style={pill(scope === 'all')}
          >
            All files
          </Pressable>
        </div>
      )}
      <div
        data-id="code-files-scroll"
        style={{
          flex: 1,
          minHeight: 0,
          overflow: 'auto',
          paddingBottom: 'var(--h-pad-bottom, 0px)',
        }}
      >
        {scope === 'changed' ? (
          changed.length === 0 ? (
            <div
              data-id="code-files-empty"
              style={{
                padding: 14,
                color: v('muted'),
                fontSize: 13.5,
                lineHeight: 1.45,
              }}
            >
              {codeEmptyText(work, cwd)}
            </div>
          ) : (
            <>
              {changed.map((a) => (
                <Pressable
                  key={a.path}
                  data-id={`code-file-${a.path}`}
                  aria-label={`Open ${relTo(a.path, cwd)}`}
                  onPress={() => {
                    choose(a.path);
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    minHeight: 36,
                    padding: '0 12px',
                    fontFamily: MONO,
                    fontSize: 12.5,
                    background:
                      selected === a.path ? v('accentSoft') : 'transparent',
                    color: selected === a.path ? v('accent') : v('text'),
                  }}
                >
                  <FilePath path={relTo(a.path, cwd)} />
                  {(aiCounts.get(a.path) ?? 0) > 0 && (
                    <AiCountChip
                      path={relTo(a.path, cwd)}
                      n={aiCounts.get(a.path) ?? 0}
                    />
                  )}
                  <span
                    style={{
                      fontSize: 11,
                      color: a.change === 'new' ? v('ok') : v('muted'),
                    }}
                  >
                    {a.change === 'new' ? 'new' : 'edited'}
                  </span>
                </Pressable>
              ))}
              {note !== null && (
                <div
                  data-id="code-files-note"
                  style={{
                    padding: 14,
                    color: v('muted'),
                    fontSize: 12.5,
                    lineHeight: 1.45,
                  }}
                >
                  {note}
                </div>
              )}
            </>
          )
        ) : (
          <CodeTree
            root={cwd}
            selected={selected}
            onPick={choose}
            aiCounts={aiCounts}
            files={files}
          />
        )}
      </div>
    </div>
  );

  const blockedText = (
    reason: 'binary' | 'large' | 'unreadable' | 'outside',
  ): string =>
    reason === 'outside'
      ? 'It is a link that leads outside this project.'
      : reason === 'binary'
        ? 'It is not a text file.'
        : reason === 'large'
          ? 'It is over 2 MB.'
          : 'It could not be read.';

  const canEdit = canEditFile(readOnly, loaded);
  const md =
    selected !== null && loaded.kind === 'text' && isMarkdownPath(selected);
  const markdownEditor = md && canEdit && !preview && !raw;
  const markdownPreview = md && !raw && (preview || !canEdit);
  const media = selected === null ? null : mediaKindForPath(selected);
  const svg = selected?.toLowerCase().endsWith('.svg') === true;
  /** The media viewer is up: any non-svg media file, or an svg on Preview. */
  const showMedia = media !== null && (!svg || preview);
  const editorPane = (
    <div
      data-id="code-editor-pane"
      style={{
        flex: 1,
        minWidth: 0,
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
          padding: '8px 12px',
          borderBottom: `1px solid ${v('line')}`,
          minHeight: 28,
        }}
      >
        {compact && (
          <Button
            data-id="code-files-toggle"
            variant="ghost"
            onClick={() => {
              setListOpen(true);
            }}
          >
            Files
          </Button>
        )}
        <span
          data-id="code-path"
          style={{
            flex: 1,
            minWidth: 74,
            fontFamily: MONO,
            fontSize: 12.5,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {current ?? ''}
          {hasDirty && (
            <span
              data-id="code-dirty"
              title="Unsaved changes"
              style={{ color: v('accent'), marginLeft: 6 }}
            >
              ●
            </span>
          )}
        </span>
        {lspEnabled &&
          selected !== null &&
          !showMedia &&
          loaded.kind === 'text' && (
            <LspStatusChip status={lsp.status} onRetry={lsp.retry} />
          )}
        {selected !== null && (canEdit || md || svg) && (
          <div style={{ display: 'flex', gap: 4 }}>
            {md ? (
              <>
                {canEdit && (
                  <Pressable
                    data-id="code-mode-markdown"
                    aria-label="Edit Markdown"
                    aria-pressed={markdownEditor}
                    style={pill(markdownEditor)}
                    onPress={() => {
                      setRaw(false);
                      setPreview(false);
                      setSel(null);
                    }}
                  >
                    Markdown
                  </Pressable>
                )}
                <Pressable
                  data-id="code-mode-raw"
                  aria-label="Show raw Markdown"
                  aria-pressed={raw}
                  style={pill(raw)}
                  onPress={() => {
                    setRaw(true);
                    setPreview(false);
                    setSel(null);
                  }}
                >
                  Raw
                </Pressable>
                <Pressable
                  data-id="code-mode-preview"
                  aria-label="Preview Markdown"
                  aria-pressed={markdownPreview}
                  style={pill(markdownPreview)}
                  onPress={() => {
                    setRaw(false);
                    setPreview(true);
                    setSel(null);
                  }}
                >
                  Preview
                </Pressable>
              </>
            ) : (
              <>
                {svg && (
                  <Pressable
                    data-id="code-mode-preview"
                    aria-label="Show the image"
                    aria-pressed={preview}
                    onPress={() => {
                      setPreview(true);
                      setSel(null);
                    }}
                    style={pill(preview)}
                  >
                    Preview
                  </Pressable>
                )}
                <Pressable
                  data-id="code-mode-read"
                  aria-label="Read the file"
                  aria-pressed={!edit && !preview}
                  onPress={() => {
                    setReadChosen(true);
                    setPreview(false);
                    setSel(null);
                  }}
                  style={pill(!edit && !preview)}
                >
                  Read
                </Pressable>
                {canEdit && (
                  <Pressable
                    data-id="code-mode-edit"
                    aria-label="Edit the file"
                    aria-pressed={edit && !preview}
                    onPress={() => {
                      setReadChosen(false);
                      setPreview(false);
                      setSel(null);
                    }}
                    style={pill(edit && !preview)}
                  >
                    Edit
                  </Pressable>
                )}
              </>
            )}
          </div>
        )}
        {!readOnly && edit && hasDirty && (
          <Button
            data-id="code-save"
            style={{ background: v('accent'), color: v('accentText') }}
            onClick={() => {
              void save();
            }}
          >
            Save
          </Button>
        )}
      </div>
      {saveError !== null && (
        <div
          data-id="code-save-error"
          style={{ padding: '6px 12px', color: v('del'), fontSize: 13 }}
        >
          {saveError}
        </div>
      )}
      {saveNote && (
        <div
          data-id="code-ai-save-note"
          style={{ padding: '6px 12px', color: v('muted'), fontSize: 13 }}
        >
          Save to include it
        </div>
      )}
      {diskChanged && hasDirty && (
        <div
          data-id="code-disk-changed"
          style={{
            padding: '6px 12px',
            color: v('text'),
            background: v('accentSoft'),
            fontSize: 13,
          }}
        >
          <span style={{ marginRight: 8 }}>This file changed on disk.</span>
          <Button
            data-id="code-disk-reload"
            aria-label="Reload from disk"
            variant="ghost"
            onClick={reloadFromDisk}
          >
            Reload
          </Button>
          <Button
            data-id="code-disk-keep"
            aria-label="Keep my edits"
            variant="ghost"
            onClick={keepMine}
          >
            Keep mine
          </Button>
        </div>
      )}
      {selected !== null &&
        !showMedia &&
        loaded.kind === 'text' &&
        !loaded.editable && (
          <div
            data-id="code-locked-note"
            style={{ padding: '6px 12px', color: v('muted'), fontSize: 13 }}
          >
            {external
              ? 'This file is outside the session folder, so it opens read-only.'
              : LOCKED_NOTE}
          </div>
        )}
      {selected === null && (
        <div
          data-id="code-empty"
          style={{ padding: 24, color: v('muted'), fontSize: 14 }}
        >
          Pick a file to read it. Select some lines to ask about them.
        </div>
      )}
      {selected !== null &&
        !showMedia &&
        !(media !== null && !svg) &&
        loaded.kind === 'loading' && (
          <div
            data-id="code-loading"
            style={{ padding: 24, color: v('muted'), fontSize: 14 }}
          >
            Loading...
          </div>
        )}
      {selected !== null && !showMedia && loaded.kind === 'blocked' && (
        <div
          data-id="code-cant-show"
          style={{
            padding: 24,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            alignItems: 'flex-start',
          }}
        >
          <div style={{ fontSize: 15, fontWeight: 600 }}>
            Can't show this file here
          </div>
          <div style={{ color: v('muted'), fontSize: 13.5 }}>
            {blockedText(loaded.reason)}
          </div>
          {/* A file on another computer (the phone) cannot open here. */}
          {files === localFileSource && (
            <Button
              data-id="code-open-in-studio"
              variant="secondary"
              onClick={() => {
                void openInStudioTab(selected).then((r) => {
                  if (r === 'unsupported') popupFor(selected);
                });
              }}
            >
              Open in Studio
            </Button>
          )}
        </div>
      )}
      {selected !== null && media !== null && showMedia && (
        <MediaViewer
          path={selected}
          kind={media.kind}
          mime={media.mime}
          local={files === localFileSource}
          cwd={cwd}
          active={active}
        />
      )}
      {selected !== null && loaded.kind === 'text' && markdownEditor && (
        <MarkdownFileEditor
          key={selected}
          path={selected}
          cwd={cwd}
          text={dirty ?? loaded.text}
          onChange={(next) => {
            hasDirtyRef.current = next !== loaded.text;
            setDirty(next);
          }}
          onSave={() => {
            void save();
          }}
        />
      )}
      {selected !== null && loaded.kind === 'text' && markdownPreview && (
        <div
          data-id="code-markdown-preview"
          style={{
            flex: 1,
            minHeight: 0,
            overflow: 'auto',
            padding: '16px 20px calc(16px + var(--h-pad-bottom, 0px))',
          }}
        >
          <Markdown
            text={dirty ?? loaded.text}
            cwd={cwd}
            linkify={files === localFileSource}
            {...(files === localFileSource
              ? { base: selected.slice(0, selected.lastIndexOf('/')) }
              : {})}
          />
        </div>
      )}
      {selected !== null &&
        !showMedia &&
        loaded.kind === 'text' &&
        !markdownPreview &&
        !markdownEditor && (
          <div
            ref={paneRef}
            data-id="code-editor-host"
            style={{
              position: 'relative',
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              fontSize: 13,
            }}
          >
            <LazyFileEditor
              key={`${selected}:${edit ? 'edit' : 'read'}`}
              ref={setEditor}
              path={selected}
              value={dirty ?? loaded.text}
              readOnly={readOnly || !edit || !loaded.editable}
              onChange={(next) => {
                // Now, not on the next render: a disk check in between would load the
                // file over this keystroke.
                hasDirtyRef.current = next !== loaded.text;
                setDirty(next);
              }}
              onSave={() => {
                void save();
              }}
              extraExtensions={lsp.extensions}
              changes={selected === review?.path ? review.changes : undefined}
              markLines={markLines}
              onAddAiComment={ai === undefined ? undefined : addAt}
              onSelectionChange={(next) => {
                // A hidden tab loses its layout and reports no selection; keep the last real one.
                if (activeRef.current) setSel(next);
              }}
            />
            {compose !== null && (
              <AiCommentInput
                anchorTop={compose.top}
                anchorLeft={compose.left}
                askOpener={compose.askOpener}
                error={composeError}
                onSubmit={submitCompose}
                onCancel={() => {
                  setCompose(null);
                }}
              />
            )}
            {barVisible && (
              <div
                data-id="selection-bar"
                style={{
                  ...barStyle,
                  height: BAR_H,
                  boxSizing: 'border-box',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '0 8px',
                  background: v('surface'),
                  border: `1px solid ${v('line')}`,
                  borderRadius: 12,
                  boxShadow: 'var(--h-shadow)',
                  zIndex: 5,
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && question.trim() !== '')
                    ask(question.trim());
                }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <Input
                    data-id="selection-input"
                    placeholder="Ask about these lines"
                    value={question}
                    onChange={setQuestion}
                  />
                </div>
                <Button
                  data-id="selection-explain"
                  variant="secondary"
                  onClick={() => {
                    ask('Explain this code.');
                  }}
                >
                  Explain
                </Button>
                {ai !== undefined && (
                  <Button
                    data-id="selection-ai"
                    aria-label="Add @ai comment"
                    variant="secondary"
                    onClick={() => {
                      setDismissed(selKey);
                      openCompose(sel.startLine, sel.endLine);
                    }}
                  >
                    @ai
                  </Button>
                )}
                <Button
                  data-id="selection-ask"
                  disabled={question.trim() === ''}
                  onClick={() => {
                    ask(question.trim());
                  }}
                >
                  Ask
                </Button>
              </div>
            )}
          </div>
        )}
    </div>
  );

  return (
    <div
      data-id="code-view"
      style={{
        ...themeVars(mode),
        flex: 1,
        minHeight: 0,
        display: 'flex',
        color: v('text'),
        fontFamily: SANS,
      }}
    >
      {showList && !review && list}
      {showEditor && editorPane}
    </div>
  );
}
