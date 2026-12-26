// The popup a file opens in: an editor (the Code tab's CodeMirror) with Save, plus a
// rendered Preview for HTML and markdown and a Tree for JSON. Safety rules match the Code tab:
// writes only inside the session folder (real path, re-checked on save), read-only for
// bytes the editor would change (invalid UTF-8, BOM, CRLF), and a confirm before
// overwriting a file that changed on disk. Images, PDFs and videos keep the preview.
import React from 'react';
import { Button, Modal, Pressable } from 'ugly-app/client';
import { native } from 'ugly-app/native';
import type { CmEditorHandle } from '../../studio/components/CodeMirrorFileEditor';
import { samePath } from '../../../shared/harness/paths';
import { assetKind } from '../assets/sessionAssets';
import { renameRead } from '../lsp/renameRead';
import { useEditorLsp } from '../lsp/useEditorLsp';
import {
  loadEditableFile,
  saveEditableFile,
  type EditorLoad,
} from '../native/editableFile';
import { openInStudioTab } from '../native/openInStudio';
import { nativeCodeFs, readViewOnlyFile } from '../native/readCodeFile';
import { RELOAD_FAILED, shouldApplyReload } from '../native/reloadDecision';
import { useRouter } from '../../router';
import { ConfirmPopup } from './ConfirmPopup';
import { FilePreview } from './FilePreview';
import {
  fileViews,
  isMarkdownPath,
  parseJson,
  VIEW_LABEL,
  type FileView,
  type FileViews,
} from './fileViewMode';
import { HtmlPreview } from './HtmlPreview';
import { JsonTree, jsonTreeVars } from './JsonTree';
import { LazyFileEditor } from './LazyFileEditor';
import { revealInFinder } from '../../studio/native/fsActions';
import { LocalFilesContext } from './localFiles';
import { LspStatusChip } from './LspStatusChip';
import { Markdown } from './Markdown';
import { MarkdownFileEditor } from './MarkdownFileEditor';
import { MediaViewer } from './MediaViewer';
import { localFileSource } from './sources';
import { MONO, SANS, themeVars, useHarnessMode, v } from './theme';

const BODY_H = 'min(70vh, 820px)';

const pill = (on: boolean): React.CSSProperties => ({
  height: 28,
  padding: '0 12px',
  borderRadius: 14,
  border: `1px solid ${on ? v('accent') : v('line')}`,
  background: on ? v('accentSoft') : v('surface'),
  color: on ? v('accent') : v('text'),
  fontSize: 12.5,
  fontWeight: 500,
  display: 'flex',
  alignItems: 'center',
  whiteSpace: 'nowrap',
});

function useEditableFile(
  path: string,
  cwd: string,
  onSaved: (text: string) => void,
) {
  const router = useRouter();
  const [loaded, setLoaded] = React.useState<EditorLoad | null>(null);
  const [dirty, setDirty] = React.useState<string | null>(null);
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const [diskChanged, setDiskChanged] = React.useState(false);
  const keptMtimeRef = React.useRef<number | null>(null);
  const hasDirty =
    dirty !== null && loaded?.kind === 'text' && dirty !== loaded.text;
  const hasDirtyRef = React.useRef(hasDirty);
  hasDirtyRef.current = hasDirty;
  const mtimeRef = React.useRef<number | null>(null);
  mtimeRef.current = loaded?.kind === 'text' ? loaded.mtime : null;

  React.useEffect(() => {
    let alive = true;
    void loadEditableFile(path, cwd).then((r) => {
      if (alive) setLoaded(r);
    });
    return () => {
      alive = false;
    };
  }, [path, cwd]);

  // Claude may edit the file while it is open: a clean buffer follows the disk, a dirty one gets a notice.
  React.useEffect(() => {
    const id = setInterval(() => {
      void (async () => {
        const known = mtimeRef.current;
        if (known === null) return;
        try {
          const st = await native.fs.stat(path);
          const d = shouldApplyReload({
            dirtyNow: hasDirtyRef.current,
            selectedNow: path,
            requestedPath: path,
            diskChanged:
              st.mtimeMs !== known &&
              !(hasDirtyRef.current && st.mtimeMs === keptMtimeRef.current),
          });
          if (d === 'flag') setDiskChanged(true);
          if (d !== 'apply') return;
          const r = await loadEditableFile(path, cwd);
          const again = shouldApplyReload({
            dirtyNow: hasDirtyRef.current,
            selectedNow: path,
            requestedPath: path,
            diskChanged: true,
          });
          if (again === 'apply') {
            setLoaded(r);
            setDirty(null);
            setDiskChanged(false);
          } else if (again === 'flag') setDiskChanged(true);
        } catch {
          /* gone or unreadable: leave the buffer alone */
        }
      })();
    }, 2000);
    return () => {
      clearInterval(id);
    };
  }, [path, cwd]);

  const reload = (): void => {
    loadEditableFile(path, cwd)
      .then((r) => {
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

  const write = async (text: string): Promise<void> => {
    try {
      const mtime = await saveEditableFile(path, cwd, text);
      setLoaded({ kind: 'text', text, mtime, editable: true, lockNote: null });
      // What was typed while the file was written is not in it.
      setDirty((now) => (now === text ? null : now));
      setDiskChanged(false);
      setSaveError(null);
      onSaved(text);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    }
  };

  const save = async (): Promise<void> => {
    if (
      loaded?.kind !== 'text' ||
      !loaded.editable ||
      dirty === null ||
      !hasDirty
    )
      return;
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
            void write(text);
          }}
        />,
        { mode: 'transient' },
      );
      return;
    }
    await write(text);
  };

  const edit = (next: string): void => {
    // Now, not on the next render: a disk check in between would load the file over
    // this keystroke.
    hasDirtyRef.current = loaded?.kind === 'text' && next !== loaded.text;
    setDirty(next);
  };

  return {
    loaded,
    dirty,
    edit,
    hasDirty,
    isDirtyNow: () => hasDirtyRef.current,
    saveError,
    diskChanged,
    save,
    reload,
    keepMine,
  };
}

function Note({
  id,
  children,
  tone = 'muted',
}: {
  id: string;
  children: React.ReactNode;
  tone?: 'muted' | 'error' | 'notice';
}): React.ReactElement {
  return (
    <div
      data-id={id}
      style={{
        fontSize: 13,
        lineHeight: 1.4,
        padding: tone === 'notice' ? '6px 10px' : 0,
        borderRadius: 8,
        color:
          tone === 'error'
            ? v('del')
            : tone === 'notice'
              ? v('text')
              : v('muted'),
        background: tone === 'notice' ? v('accentSoft') : 'transparent',
      }}
    >
      {children}
    </div>
  );
}

export function CommandFileNotice({ path }: { path: string }) {
  const [failed, setFailed] = React.useState(false);
  return (
    <Note id="command-file" tone="notice">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <span style={{ flex: '1 1 220px' }}>
          Review the saved script before running it. Double-click the file in
          Finder to run it in Terminal.
        </span>
        <Button
          data-id="command-reveal"
          variant="secondary"
          onClick={() => {
            setFailed(false);
            void revealInFinder(path).catch(() => {
              setFailed(true);
            });
          }}
        >
          Show in Finder
        </Button>
      </div>
      {failed && (
        <div role="alert" style={{ overflowWrap: 'anywhere' }}>
          Could not show the file. In Finder, press ⇧⌘G and enter {path}
        </div>
      )}
    </Note>
  );
}

function TextFile({
  abs,
  hash = '',
  cwd,
  outside,
  local,
  editorRef,
  onDirtyChange,
}: {
  abs: string;
  hash?: string;
  cwd: string;
  outside: boolean;
  local: boolean;
  editorRef: React.RefObject<CmEditorHandle | null>;
  onDirtyChange: (dirty: boolean) => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  const router = useRouter();
  const lspOn = local && !outside;
  const saved = React.useRef<(text: string) => void>(() => undefined);
  const f = useEditableFile(abs, cwd, (text) => {
    saved.current(text);
  });
  const [views, setViews] = React.useState<FileViews | null>(null);
  const [view, setView] = React.useState<FileView>('source');
  // Completion, hover and diagnostics; a jump only lands inside this file (spec ruling 16).
  const lsp = useEditorLsp({
    path: f.loaded?.kind === 'text' && view === 'source' ? abs : '',
    sessionRoot: cwd,
    enabled: lspOn,
    openPath: (p) =>
      Promise.resolve(
        samePath(p, abs) ? (editorRef.current?.view() ?? null) : null,
      ),
    readFile: async (p) => {
      const r = await readViewOnlyFile(nativeCodeFs, p);
      return r.kind === 'text' ? r.text : null;
    },
    hasUnsaved: f.isDirtyNow,
    rename: {
      readFile: async (p) => renameRead(await localFileSource.read(p, cwd)),
      writeFile: async (p, text) => {
        await saveEditableFile(p, cwd, text);
      },
      confirm: (n) =>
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
    },
  });
  saved.current = lsp.didSave;
  React.useEffect(() => {
    onDirtyChange(f.hasDirty);
  }, [f.hasDirty, onDirtyChange]);
  // The mode is chosen once, from the text as first loaded.
  React.useEffect(() => {
    if (views !== null || f.loaded?.kind !== 'text') return;
    const fv = fileViews(abs, f.loaded.text);
    if (fv.views.includes('markdown') && (!local || !f.loaded.editable)) {
      fv.views = ['preview', 'source'];
      fv.initial = 'preview';
    }
    setViews(fv);
    setView(fv.initial);
  }, [f.loaded, views, abs, local]);

  if (f.loaded === null) {
    return (
      <div
        data-id="file-editor-loading"
        style={{ color: v('muted'), fontSize: 13 }}
      >
        Loading...
      </div>
    );
  }
  if (f.loaded.kind === 'blocked') {
    return (
      <div
        data-id="file-editor-blocked"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          alignItems: 'flex-start',
        }}
      >
        <div style={{ fontSize: 15, fontWeight: 600 }}>
          Can't open this file here
        </div>
        <div style={{ color: v('muted'), fontSize: 13.5 }}>
          {f.loaded.reason}
        </div>
        <Button
          data-id="file-editor-open-in-studio"
          variant="secondary"
          onClick={() => {
            void openInStudioTab(abs);
          }}
        >
          Open in Studio
        </Button>
      </div>
    );
  }
  const text = f.dirty ?? f.loaded.text;
  const json = view === 'tree' ? parseJson(text) : null;
  const md = isMarkdownPath(abs);
  const label = (x: FileView) => (md && x === 'source' ? 'Raw' : VIEW_LABEL[x]);
  const showSave =
    f.loaded.editable && (!md || view !== 'preview' || f.hasDirty);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div
        style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 30 }}
      >
        {views !== null && views.views.length > 1 && (
          <div data-id="file-views" style={{ display: 'flex', gap: 4 }}>
            {views.views.map((x) => (
              <Pressable
                key={x}
                data-id={`file-view-${x}`}
                aria-label={`Show ${label(x)}`}
                aria-pressed={view === x}
                onPress={() => {
                  setView(x);
                }}
                style={pill(view === x)}
              >
                {label(x)}
              </Pressable>
            ))}
          </div>
        )}
        <span style={{ flex: 1 }} />
        {lspOn && view === 'source' && (
          <LspStatusChip status={lsp.status} onRetry={lsp.retry} />
        )}
        {f.hasDirty && (
          <span
            data-id="file-editor-dirty"
            style={{ fontSize: 12.5, color: v('muted') }}
          >
            Unsaved changes
          </span>
        )}
        {showSave && (
          <Button
            data-id="file-editor-save"
            style={{ background: v('accent'), color: v('accentText') }}
            disabled={!f.hasDirty}
            onClick={() => {
              void f.save();
            }}
          >
            Save
          </Button>
        )}
      </div>
      {local && /\.command$/i.test(abs) && <CommandFileNotice path={abs} />}
      {f.loaded.lockNote !== null && (
        <Note id="file-editor-locked">{f.loaded.lockNote}</Note>
      )}
      {views?.note !== undefined && (
        <Note id="file-editor-json-note">{views.note}</Note>
      )}
      {f.saveError !== null && (
        <Note id="file-editor-save-error" tone="error">
          {f.saveError}
        </Note>
      )}
      {f.diskChanged && f.hasDirty && (
        <Note id="file-editor-disk-changed" tone="notice">
          <span style={{ marginRight: 8 }}>This file changed on disk.</span>
          <Button
            data-id="file-editor-disk-reload"
            aria-label="Reload from disk"
            variant="ghost"
            onClick={f.reload}
          >
            Reload
          </Button>
          <Button
            data-id="file-editor-disk-keep"
            aria-label="Keep my edits"
            variant="ghost"
            onClick={f.keepMine}
          >
            Keep mine
          </Button>
        </Note>
      )}
      <div
        data-id="file-editor-body"
        style={{
          height: BODY_H,
          display: 'flex',
          flexDirection: 'column',
          minHeight: 0,
          border: `1px solid ${v('line')}`,
          borderRadius: 10,
          overflow: 'hidden',
          fontSize: 13,
        }}
      >
        {view === 'markdown' && f.loaded.editable && local && (
          <MarkdownFileEditor
            path={abs}
            cwd={cwd}
            text={text}
            onChange={f.edit}
            onSave={() => {
              void f.save();
            }}
          />
        )}
        {view === 'preview' && md && (
          <div
            data-id="file-markdown-preview"
            style={{
              flex: 1,
              minHeight: 0,
              overflow: 'auto',
              padding: '16px 20px',
            }}
          >
            <Markdown
              text={text}
              cwd={cwd}
              base={abs.slice(0, abs.lastIndexOf('/'))}
            />
          </div>
        )}
        {view === 'preview' && !md && (
          <HtmlPreview hash={hash} path={abs} html={text} />
        )}
        {view === 'tree' && json !== null && (
          <div
            style={{
              ...jsonTreeVars(mode === 'dark'),
              flex: 1,
              minHeight: 0,
              overflow: 'auto',
              padding: 12,
            }}
          >
            {json.ok ? (
              <JsonTree value={json.value} />
            ) : (
              <Note id="file-editor-json-invalid">{`This JSON does not parse right now: ${json.error}`}</Note>
            )}
          </div>
        )}
        {view === 'source' && (
          <LazyFileEditor
            ref={editorRef}
            path={abs}
            value={text}
            readOnly={!f.loaded.editable}
            onChange={(next) => {
              f.edit(next);
            }}
            onSave={() => {
              void f.save();
            }}
            extraExtensions={lsp.extensions}
          />
        )}
      </div>
    </div>
  );
}

export function FileEditorPopup({
  abs,
  hash = '',
  cwd,
  outside,
  local,
  onClose,
}: {
  abs: string;
  hash?: string;
  cwd: string;
  outside: boolean;
  /** The file is on this computer; false on a phone, which never gets a language server. */
  local: boolean;
  onClose: () => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  const router = useRouter();
  const name = abs.slice(abs.lastIndexOf('/') + 1);
  const kind = assetKind(abs);
  const ugm = abs.toLowerCase().endsWith('.ugm');
  const media = ugm || kind === 'image' || kind === 'pdf' || kind === 'video';
  const dirtyRef = React.useRef(false);
  const onDirtyChange = React.useCallback((d: boolean) => {
    dirtyRef.current = d;
  }, []);
  const editorRef = React.useRef<CmEditorHandle | null>(null);
  // Overlay says why it closes. It takes Escape before the editor sees it, so a
  // completion list, a rename box or the search panel is closed from here first.
  const close = (reason?: unknown): void => {
    if (reason === 'escape' && editorRef.current?.dismissPopups() === true)
      return;
    if (!dirtyRef.current) {
      onClose();
      return;
    }
    const popup = router.openPopup(
      <ConfirmPopup
        title="Discard your changes?"
        body="This file has changes you have not saved. Closing drops them."
        confirmLabel="Discard"
        onCancel={() => {
          popup.hide();
        }}
        onConfirm={() => {
          popup.hide();
          onClose();
        }}
      />,
      { mode: 'transient' },
    );
  };
  return (
    <Modal
      title={name}
      onClose={close}
      width={
        media && kind !== 'image' ? 640 : 'min(1100px, calc(100vw - 2rem))'
      }
      data-id="file-preview-popup"
    >
      <div
        style={{
          ...themeVars(mode),
          fontFamily: SANS,
          color: v('text'),
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div
          data-id="file-editor-path"
          title={abs}
          style={{
            display: 'flex',
            gap: 8,
            alignItems: 'baseline',
            fontFamily: MONO,
            fontSize: 12,
            color: v('muted'),
            minWidth: 0,
          }}
        >
          <span
            style={{
              flex: 1,
              minWidth: 0,
              overflowWrap: 'anywhere',
            }}
          >
            {abs}
          </span>
          {outside && (
            <span data-id="file-outside-repo" style={{ flexShrink: 0 }}>
              outside repo
            </span>
          )}
        </div>
        {ugm ? (
          <div style={{ height: BODY_H, display: 'flex' }}>
            <MediaViewer
              path={abs}
              kind="ugm"
              mime="application/octet-stream"
              local={local}
              cwd={cwd}
              active
            />
          </div>
        ) : media ? (
          <FilePreview path={abs} kind={kind} />
        ) : (
          <LocalFilesContext.Provider value={local}>
            <TextFile
              hash={hash}
              abs={abs}
              cwd={cwd}
              outside={outside}
              local={local}
              editorRef={editorRef}
              onDirtyChange={onDirtyChange}
            />
          </LocalFilesContext.Provider>
        )}
      </div>
    </Modal>
  );
}
