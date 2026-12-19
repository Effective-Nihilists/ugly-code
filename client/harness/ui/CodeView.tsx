// The Code tab: files on the left (changed in this session, or the whole tree), the
// editor on the right. Selecting lines shows a small bar; Explain / Ask put a prompt
// into the composer and switch to Chat, and the user presses the normal Send.
import React from 'react';
import { Button, Input, Pressable } from 'ugly-app/client';
import { native } from 'ugly-app/native';
import {
  CodeMirrorFileEditor,
  type CmEditorHandle,
  type CmSelection,
} from '../../studio/components/CodeMirrorFileEditor';
import { isInside, type Asset } from '../assets/sessionAssets';
import { resolveInside } from '../native/containment';
import { openInStudioTab } from '../native/openInStudio';
import { shouldApplyReload } from '../native/reloadDecision';
import { decodeFile, LOCKED_NOTE } from '../native/textDecode';
import { useRouter } from '../../router';
import { selectionPrompt } from './askAboutSelection';
import { CodeTree } from './CodeTree';
import { ConfirmPopup } from './ConfirmPopup';
import { useOpenFilePopup } from './FileLink';
import { MONO, SANS, themeVars, useHarnessMode, v } from './theme';

export const MAX_CODE_FILE_BYTES = 2 * 1024 * 1024;
const BAR_H = 46;
const BAR_GAP = 6;

type Loaded =
  | { kind: 'loading' }
  | { kind: 'text'; text: string; mtime: number; editable: boolean }
  | { kind: 'blocked'; reason: 'binary' | 'large' | 'unreadable' | 'outside' };

async function loadCodeFile(path: string, cwd: string): Promise<Loaded> {
  try {
    // A link that resolves outside the project is never read.
    if ((await resolveInside(path, cwd)) === null)
      return { kind: 'blocked', reason: 'outside' };
    const st = await native.fs.stat(path);
    if (!st.isFile) return { kind: 'blocked', reason: 'unreadable' };
    if (st.size > MAX_CODE_FILE_BYTES)
      return { kind: 'blocked', reason: 'large' };
    const bytes = await native.fs.readFileBytes(path);
    if (bytes.includes(0)) return { kind: 'blocked', reason: 'binary' };
    const d = decodeFile(bytes);
    return {
      kind: 'text',
      text: d.text,
      mtime: st.mtimeMs,
      editable: d.editable,
    };
  } catch {
    return { kind: 'blocked', reason: 'unreadable' };
  }
}

function relTo(path: string, cwd: string): string {
  const root = cwd.replace(/\/+$/, '');
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
}

const pill = (on: boolean): React.CSSProperties => ({
  height: 30,
  padding: '0 12px',
  borderRadius: 15,
  border: `1px solid ${on ? v('accent') : v('line')}`,
  background: on ? v('accentSoft') : v('surface'),
  color: on ? v('accent') : v('text'),
  fontSize: 13,
  fontWeight: 500,
  display: 'flex',
  alignItems: 'center',
  whiteSpace: 'nowrap',
});

export function CodeView({
  cwd,
  assets,
  compact,
  active,
  onAsk,
}: {
  cwd: string;
  assets: Asset[];
  compact: boolean;
  /** False while the Code tab is hidden: polling and key listeners pause. */
  active: boolean;
  /** Receives the finished prompt; the page switches to Chat and fills the composer. */
  onAsk: (prompt: string) => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  const router = useRouter();
  const popupFor = useOpenFilePopup(cwd);
  const [scope, setScope] = React.useState<'changed' | 'all'>('changed');
  const [selected, setSelected] = React.useState<string | null>(null);
  const [loaded, setLoaded] = React.useState<Loaded>({ kind: 'loading' });
  const [edit, setEdit] = React.useState(false);
  const [dirty, setDirty] = React.useState<string | null>(null);
  const [listOpen, setListOpen] = React.useState(true);
  const [sel, setSel] = React.useState<CmSelection | null>(null);
  const [dismissed, setDismissed] = React.useState('');
  const [question, setQuestion] = React.useState('');
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const editorRef = React.useRef<CmEditorHandle>(null);
  const paneRef = React.useRef<HTMLDivElement>(null);
  const activeRef = React.useRef(active);
  activeRef.current = active;

  const changed = React.useMemo(
    () => assets.filter((a) => isInside(a.path, cwd)),
    [assets, cwd],
  );
  const hasDirty =
    dirty !== null && loaded.kind === 'text' && dirty !== loaded.text;

  // Latest values for async callbacks: a disk check resolves after the user may have typed.
  const hasDirtyRef = React.useRef(hasDirty);
  hasDirtyRef.current = hasDirty;
  const selectedRef = React.useRef(selected);
  selectedRef.current = selected;
  const mtimeRef = React.useRef<number | null>(null);
  mtimeRef.current = loaded.kind === 'text' ? loaded.mtime : null;
  const [diskChanged, setDiskChanged] = React.useState(false);

  /** Stat the open file; reload it into a clean buffer, or flag a notice when the buffer has edits. */
  const checkDisk = React.useCallback(
    async (path: string): Promise<void> => {
      try {
        const known = mtimeRef.current;
        const st = await native.fs.stat(path);
        const changedOnDisk = known !== null && st.mtimeMs !== known;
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
        const r = await loadCodeFile(path, cwd);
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
    [cwd],
  );

  React.useEffect(() => {
    if (selected === null) return;
    let alive = true;
    setLoaded({ kind: 'loading' });
    setDirty(null);
    setSel(null);
    setSaveError(null);
    setDiskChanged(false);
    void loadCodeFile(selected, cwd).then((r) => {
      if (alive) setLoaded(r);
    });
    return () => {
      alive = false;
    };
  }, [selected, cwd]);

  // Resync once when the tab comes back: Claude may have edited the file meanwhile.
  React.useEffect(() => {
    if (active && selectedRef.current !== null)
      void checkDisk(selectedRef.current);
  }, [active, checkDisk]);

  // Claude edits files while this is open: a clean buffer follows the disk, a dirty one gets a notice.
  React.useEffect(() => {
    if (!active || selected === null) return;
    const id = setInterval(() => {
      void checkDisk(selected);
    }, 2000);
    return () => {
      clearInterval(id);
    };
  }, [active, selected, checkDisk]);

  const choose = (abs: string): void => {
    if (!isInside(abs, cwd) || abs === selected) {
      if (compact) setListOpen(false);
      return;
    }
    const go = (): void => {
      setEdit(false);
      setSelected(abs);
      if (compact) setListOpen(false);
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
        }}
        onConfirm={() => {
          popup.hide();
          go();
        }}
      />,
      { mode: 'transient' },
    );
  };

  const write = async (path: string, text: string): Promise<void> => {
    try {
      if ((await resolveInside(path, cwd)) === null)
        throw new Error(
          'This file is a link that leads outside the project, so it was not written.',
        );
      await native.fs.writeFile(path, text);
      const st = await native.fs.stat(path);
      setLoaded({ kind: 'text', text, mtime: st.mtimeMs, editable: true });
      setDirty(null);
      setDiskChanged(false);
      setSaveError(null);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    }
  };

  const save = async (): Promise<void> => {
    if (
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
          body="Claude or another program changed this file after you opened it. Saving replaces those changes with yours."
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
      <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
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
              Nothing has changed yet. Switch to All files to read the project.
            </div>
          ) : (
            changed.map((a) => (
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
                <span
                  style={{
                    flex: 1,
                    minWidth: 0,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {relTo(a.path, cwd)}
                </span>
                <span
                  style={{
                    fontSize: 11,
                    color: a.change === 'new' ? v('ok') : v('muted'),
                  }}
                >
                  {a.change === 'new' ? 'new' : 'edited'}
                </span>
              </Pressable>
            ))
          )
        ) : (
          <CodeTree root={cwd} selected={selected} onPick={choose} />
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
            minWidth: 0,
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
        {selected !== null && loaded.kind === 'text' && loaded.editable && (
          <div style={{ display: 'flex', gap: 4 }}>
            <Pressable
              data-id="code-mode-read"
              onPress={() => {
                setEdit(false);
                setSel(null);
              }}
              style={pill(!edit)}
            >
              Read
            </Pressable>
            <Pressable
              data-id="code-mode-edit"
              onPress={() => {
                setEdit(true);
                setSel(null);
              }}
              style={pill(edit)}
            >
              Edit
            </Pressable>
          </div>
        )}
        {edit && hasDirty && (
          <Button
            data-id="code-save"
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
          This file changed on disk. Your edits are kept; saving asks before it
          replaces the new version.
        </div>
      )}
      {selected !== null && loaded.kind === 'text' && !loaded.editable && (
        <div
          data-id="code-locked-note"
          style={{ padding: '6px 12px', color: v('muted'), fontSize: 13 }}
        >
          {LOCKED_NOTE}
        </div>
      )}
      {selected === null && (
        <div
          data-id="code-empty"
          style={{ padding: 24, color: v('muted'), fontSize: 14 }}
        >
          Pick a file to read it. Select some lines to ask Claude about them.
        </div>
      )}
      {selected !== null && loaded.kind === 'loading' && (
        <div
          data-id="code-loading"
          style={{ padding: 24, color: v('muted'), fontSize: 14 }}
        >
          Loading...
        </div>
      )}
      {selected !== null && loaded.kind === 'blocked' && (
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
        </div>
      )}
      {selected !== null && loaded.kind === 'text' && (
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
          <CodeMirrorFileEditor
            key={`${selected}:${edit ? 'edit' : 'read'}`}
            ref={editorRef}
            path={selected}
            value={dirty ?? loaded.text}
            readOnly={!edit || !loaded.editable}
            onChange={(next) => {
              setDirty(next);
            }}
            onSave={() => {
              void save();
            }}
            onDefinition={() => undefined}
            onImplementation={() => undefined}
            onReferences={() => undefined}
            hoverAt={() => Promise.resolve(null)}
            onSelectionChange={(next) => {
              // A hidden tab loses its layout and reports no selection; keep the last real one.
              if (activeRef.current) setSel(next);
            }}
          />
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
      {showList && list}
      {showEditor && editorPane}
    </div>
  );
}
