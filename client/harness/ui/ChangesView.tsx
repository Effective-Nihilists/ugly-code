// The Changes tab: scope pills (last turn / whole session / this session's files /
// all uncommitted / a commit),
// a file list with reviewed checkboxes, and a unified diff per file. Diff text comes
// from the harness-index task (capped at 2 MB); files render lazily.
import React from 'react';
import {
  Button,
  FlatList,
  type FlatListHandle,
  Input,
  Modal,
  Pressable,
  ScrollView,
} from 'ugly-app/client';
import { useRouter } from '../../router';
import type { AiScan } from '../../../shared/harness/aiCommentSchemas';
import type { AiOpener } from '../../../shared/harness/aiComments';
import { loadEditableFile } from '../native/editableFile';
import type { CommitInfo } from '../git/commitLog';
import type { DiffScope } from '../git/turnSnapshots';
import { AiCommentInput } from './AiCommentInput';
import type { AiCommentsApi } from './aiCommentsApi';
import { selectionPrompt } from './askAboutSelection';
import { aiCountFor, anchorInWorking } from './changesAnchor';
import { parseUnifiedDiff, type DiffFile } from './diffModel';
import { localChangesSource, type ChangesSource } from './sources';
import { changesEmptyText, workKey, type WorkState } from './sessionWorkModel';
import { MONO, SANS, themeVars, useHarnessMode, v } from './theme';

export const ASK_COMMIT_TEXT = 'Commit these changes with a clear message.';
/** Past this many files or diff lines, files start collapsed. */
export const AUTO_EXPAND_FILES = 30;
export const AUTO_EXPAND_LINES = 2000;
const LINES_PER_CHUNK = 500;

type Pill = 'turn' | 'session' | 'written' | 'uncommitted' | 'commit';

export interface PillSpec {
  id: Pill;
  label: string;
}

/**
 * Which scope pills a session gets. Without turn refs (a folder of repos, a failed
 * snapshot) the session's own files come first; the whole repo is one tap away.
 */
export function pillsFor(
  turns: number[],
  scopeTurn: number | undefined,
): PillSpec[] {
  const commit: PillSpec = { id: 'commit', label: 'Pick a commit' };
  const all: PillSpec = { id: 'uncommitted', label: 'All uncommitted' };
  if (turns.length === 0)
    return [{ id: 'written', label: 'This session' }, all, commit];
  const last = turns[turns.length - 1];
  const label =
    scopeTurn !== undefined && scopeTurn !== last
      ? `Turn ${scopeTurn}`
      : 'Last turn';
  // Snapshots that start later miss the turns before them (made in a terminal, say):
  // then the snapshot scope says so, and the session's own files get their pill too.
  if (turns[0] > 1)
    return [
      { id: 'turn', label },
      { id: 'written', label: 'This session' },
      { id: 'session', label: `Since turn ${turns[0]}` },
      all,
      commit,
    ];
  return [
    { id: 'turn', label },
    { id: 'session', label: 'Whole session' },
    all,
    commit,
  ];
}

/** `wrote`: the session wrote files here. A repo it never touched opens on the whole repo. */
export function defaultPill(turns: number[], wrote = true): Pill {
  if (turns.length > 0) return 'turn';
  return wrote ? 'written' : 'uncommitted';
}

/** A turn asked for (Review on a turn row) that has no snapshot. */
export function missingTurn(
  turns: number[],
  scopeTurn: number | undefined,
): number | null {
  return scopeTurn !== undefined && !turns.includes(scopeTurn)
    ? scopeTurn
    : null;
}

export function scopeOf(
  pill: Pill,
  turns: number[],
  scopeTurn: number | undefined,
  sha: string | null,
  /** The files the session wrote (absolute), for the This session pill. */
  written: string[] = [],
): DiffScope | null {
  if (pill === 'session') return { kind: 'session' };
  if (pill === 'written') return { kind: 'written', paths: written };
  if (pill === 'uncommitted') return { kind: 'uncommitted' };
  if (pill === 'commit') return sha === null ? null : { kind: 'commit', sha };
  // Never fall back to another turn silently: the view says there is no snapshot.
  if (missingTurn(turns, scopeTurn) !== null) return null;
  if (scopeTurn !== undefined && scopeTurn !== turns[turns.length - 1])
    return { kind: 'turn', turn: scopeTurn };
  return { kind: 'lastTurn' };
}

/** Every path the diff touches; a rename also needs its old path so the deletion is staged. */
export function commitPaths(files: DiffFile[]): string[] {
  const out = new Set<string>();
  for (const f of files) {
    out.add(f.path);
    if (f.oldPath !== undefined) out.add(f.oldPath);
  }
  return [...out];
}

function totalLines(files: DiffFile[]): number {
  return files.reduce((n, f) => n + f.added + f.removed, 0);
}

const pillStyle = (on: boolean): React.CSSProperties => ({
  height: 34,
  padding: '0 14px',
  borderRadius: 17,
  border: `1px solid ${on ? v('accent') : v('line')}`,
  background: on ? v('accentSoft') : v('surface'),
  color: on ? v('accent') : v('text'),
  fontSize: 13.5,
  fontWeight: 500,
  whiteSpace: 'nowrap',
  display: 'flex',
  alignItems: 'center',
});

function lineBg(kind: 'ctx' | 'add' | 'del'): string {
  if (kind === 'add') return 'color-mix(in srgb, var(--h-ok) 14%, transparent)';
  if (kind === 'del')
    return 'color-mix(in srgb, var(--h-del) 14%, transparent)';
  return 'transparent';
}

/** What the Changes view needs of the session's @ai comments. */
export interface ChangesAi {
  api: AiCommentsApi;
  scan: AiScan | null;
  refresh(): void;
}

/** Everything a diff row needs to add an @ai comment. */
interface DiffAiCtx {
  ai: ChangesAi;
  /** The repo's top folder: diff paths are relative to it. */
  repoRoot: string;
  onPrefill: (text: string) => void;
}

const PLUS_W = 20;
const GONE_TEXT = 'This code is no longer in the file';
const ASK_STYLE = 'How do comments start in this file?';

export function aiWarningText(n: number): string {
  return `${n} @ai comment${n === 1 ? '' : 's'} will be committed`;
}

interface Pick {
  hunk: number;
  anchor: number;
  to: number;
}
const span = (p: Pick): { from: number; to: number } => ({
  from: Math.min(p.anchor, p.to),
  to: Math.max(p.anchor, p.to),
});

/** One file's diff lines; also the compare page's "Diff A against B" (no aiCtx there). */
export function FileBody({
  onLine,
  file,
  emptyNote,
  aiCtx,
}: {
  onLine?: ((line: number, side: 'LEFT' | 'RIGHT') => void) | undefined;
  file: DiffFile;
  /** Said when the diff came without this file's lines. */
  emptyNote?: string;
  aiCtx?: DiffAiCtx;
}): React.ReactElement {
  const [shown, setShown] = React.useState(LINES_PER_CHUNK);
  const [hover, setHover] = React.useState<string | null>(null);
  const [drag, setDrag] = React.useState<Pick | null>(null);
  const [last, setLast] = React.useState<Pick | null>(null);
  const [compose, setCompose] = React.useState<{
    pick: Pick;
    top: number;
  } | null>(null);
  const [askOpener, setAskOpener] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [aiError, setAiError] = React.useState<string | null>(null);
  /** Offer "Ask in chat" under the error instead of closing the input. */
  const [canAsk, setCanAsk] = React.useState(false);
  const [focusKey, setFocusKey] = React.useState<string | null>(null);
  const askRef = React.useRef<(() => void) | null>(null);
  const rows = React.useRef(new Map<string, HTMLDivElement>());
  const dragRef = React.useRef<Pick | null>(null);
  dragRef.current = drag;

  const open = (p: Pick): void => {
    const el = rows.current.get(`${p.hunk}-${span(p).to}`);
    setLast(p);
    setAskOpener(false);
    setAiError(null);
    setCanAsk(false);
    setCompose({
      pick: p,
      top: el === undefined ? 0 : el.offsetTop + el.offsetHeight + 4,
    });
  };
  // A drag ends wherever the pointer is released.
  React.useEffect(() => {
    if (drag === null) return;
    const up = (): void => {
      const d = dragRef.current;
      setDrag(null);
      if (d !== null) open(d);
    };
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, [drag === null]);

  const submit = async (text: string, opener?: AiOpener): Promise<void> => {
    if (aiCtx === undefined || compose === null) return;
    const { from, to } = span(compose.pick);
    const hunkLines = file.hunks[compose.pick.hunk]?.lines ?? [];
    const picked = hunkLines.slice(from, to + 1);
    const nums = picked
      .map((l) => l.newNo ?? l.oldNo ?? 0)
      .filter((n) => n > 0);
    const newNums = picked.flatMap((l) =>
      l.newNo === undefined ? [] : [l.newNo],
    );
    const useNums = newNums.length > 0 ? newNums : nums;
    const abs = `${aiCtx.repoRoot.replace(/\/+$/, '')}/${file.path}`;
    const askChat = (): void => {
      aiCtx.onPrefill(
        selectionPrompt(
          abs,
          useNums[0] ?? 1,
          useNums[useNums.length - 1] ?? 1,
          picked.map((l) => l.text).join('\n'),
          '',
          aiCtx.repoRoot,
        ),
      );
      setCompose(null);
    };
    const offerAsk = (msg: string): void => {
      askRef.current = askChat;
      setAiError(msg);
      setCanAsk(true);
    };
    setBusy(true);
    setAiError(null);
    setCanAsk(false);
    try {
      const loaded = await loadEditableFile(abs, aiCtx.repoRoot);
      if (loaded.kind === 'blocked') {
        if (file.status === 'deleted') offerAsk(GONE_TEXT);
        else setAiError(loaded.reason);
        return;
      }
      const a = anchorInWorking(
        { file, hunk: compose.pick.hunk, from, to },
        loaded.text.split(/\r?\n/),
      );
      if (a.kind === 'gone') {
        offerAsk(GONE_TEXT);
        return;
      }
      const r = await aiCtx.ai.api.insert({
        path: abs,
        beforeLine: a.beforeLine,
        expectLine: a.expectLine,
        text,
        rangeLines: a.rangeLines,
        ...(a.removedQuote !== undefined
          ? { removedQuote: a.removedQuote }
          : {}),
        ...(opener !== undefined ? { opener } : {}),
      });
      if (r.ok) {
        setCompose(null);
        aiCtx.ai.refresh();
      } else if (r.askInChat === true) offerAsk(r.error);
      else if (r.error === ASK_STYLE) {
        setAskOpener(true);
        setAiError(null);
      } else setAiError(r.error);
    } catch (e) {
      setAiError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  if (file.binary) {
    return (
      <div
        data-id={`diff-binary-${file.path}`}
        style={{ padding: '12px 16px', color: v('muted'), fontSize: 13 }}
      >
        Binary file, no preview.
      </div>
    );
  }
  if (file.hunks.length === 0) {
    return (
      <div style={{ padding: '12px 16px', color: v('muted'), fontSize: 13 }}>
        {file.status === 'renamed'
          ? `Renamed from ${file.oldPath ?? 'an earlier path'}.`
          : (emptyNote ?? 'No content changes.')}
      </div>
    );
  }
  let budget = shown;
  const total = file.hunks.reduce((n, h) => n + h.lines.length, 0);
  return (
    <div style={{ position: 'relative' }}>
      <div
        style={{
          fontFamily: MONO,
          fontSize: 12.5,
          lineHeight: 1.6,
          overflowX: 'auto',
        }}
      >
        {file.hunks.map((h, hi) => {
          if (budget <= 0) return null;
          const lines = h.lines.slice(0, budget);
          budget -= lines.length;
          return (
            <div key={hi}>
              <div
                style={{
                  padding: '2px 16px',
                  color: v('muted'),
                  background: v('raised'),
                }}
              >
                {h.header}
              </div>
              {lines.map((l, i) => {
                const key = `${hi}-${i}`;
                const sel =
                  drag !== null && drag.hunk === hi
                    ? span(drag)
                    : compose !== null && compose.pick.hunk === hi
                      ? span(compose.pick)
                      : null;
                const picked = sel !== null && i >= sel.from && i <= sel.to;
                return (
                  <div
                    key={i}
                    ref={(el) => {
                      if (el === null) rows.current.delete(key);
                      else rows.current.set(key, el);
                    }}
                    data-id={`diff-line-${l.kind}`}
                    onPointerEnter={() => {
                      setHover(key);
                      if (drag !== null && drag.hunk === hi)
                        setDrag({ ...drag, to: i });
                    }}
                    onPointerLeave={() => {
                      setHover((h) => (h === key ? null : h));
                    }}
                    style={{
                      display: 'flex',
                      background: picked ? v('accentSoft') : lineBg(l.kind),
                      minWidth: 'max-content',
                    }}
                  >
                    {onLine && (
                      <Pressable
                        data-id="git-line"
                        aria-label={
                          'Comment on line ' + String(l.newNo ?? l.oldNo)
                        }
                        style={{ width: 26, color: v('accent') }}
                        onPress={() => {
                          onLine(
                            l.newNo ?? l.oldNo ?? 1,
                            l.newNo === undefined ? 'LEFT' : 'RIGHT',
                          );
                        }}
                      >
                        +
                      </Pressable>
                    )}
                    {aiCtx !== undefined && (
                      // A raw element: Pressable only reports a completed press, and a
                      // range needs pointerdown, pointerenter on other rows and pointerup.
                      <div
                        data-id="diff-ai-add"
                        role="button"
                        tabIndex={0}
                        aria-label="Add @ai comment"
                        onPointerDown={(e) => {
                          e.preventDefault();
                          (e.target as Element).releasePointerCapture(
                            e.pointerId,
                          );
                          if (e.shiftKey && last !== null && last.hunk === hi)
                            setDrag({ hunk: hi, anchor: last.anchor, to: i });
                          else setDrag({ hunk: hi, anchor: i, to: i });
                        }}
                        onFocus={() => {
                          setFocusKey(key);
                        }}
                        onBlur={() => {
                          setFocusKey((k) => (k === key ? null : k));
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            open({ hunk: hi, anchor: i, to: i });
                          }
                        }}
                        style={{
                          width: PLUS_W,
                          flexShrink: 0,
                          textAlign: 'center',
                          cursor: 'pointer',
                          userSelect: 'none',
                          touchAction: 'none',
                          color: v('accent'),
                          opacity:
                            hover === key || picked || focusKey === key ? 1 : 0,
                        }}
                      >
                        +
                      </div>
                    )}
                    <span
                      style={{
                        width: 44,
                        textAlign: 'right',
                        paddingRight: 8,
                        color: v('muted'),
                        flexShrink: 0,
                        userSelect: 'none',
                      }}
                    >
                      {l.oldNo ?? ''}
                    </span>
                    <span
                      style={{
                        width: 44,
                        textAlign: 'right',
                        paddingRight: 8,
                        color: v('muted'),
                        flexShrink: 0,
                        userSelect: 'none',
                      }}
                    >
                      {l.newNo ?? ''}
                    </span>
                    <span
                      style={{
                        width: 16,
                        flexShrink: 0,
                        color:
                          l.kind === 'add'
                            ? v('ok')
                            : l.kind === 'del'
                              ? v('del')
                              : v('muted'),
                        userSelect: 'none',
                      }}
                    >
                      {l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '}
                    </span>
                    <span style={{ whiteSpace: 'pre', paddingRight: 16 }}>
                      {l.text}
                      {l.noNewline === true && (
                        <span style={{ color: v('muted') }}>
                          {' '}
                          (no newline at end of file)
                        </span>
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
          );
        })}
        {total > shown && (
          <div style={{ padding: 10 }}>
            <Button
              data-id={`diff-more-${file.path}`}
              variant="ghost"
              onClick={() => {
                setShown((n) => n + LINES_PER_CHUNK);
              }}
            >
              {`Show ${Math.min(LINES_PER_CHUNK, total - shown)} more lines`}
            </Button>
          </div>
        )}
      </div>
      {compose !== null && aiCtx !== undefined && (
        <AiCommentInput
          anchorTop={compose.top}
          anchorLeft={PLUS_W + 8}
          askOpener={askOpener}
          busy={busy}
          error={aiError}
          extra={
            canAsk ? (
              <Button
                data-id="diff-ai-ask"
                aria-label="Ask in chat"
                variant="ghost"
                onClick={() => {
                  askRef.current?.();
                }}
              >
                Ask in chat
              </Button>
            ) : undefined
          }
          onSubmit={(text, opener) => {
            void submit(text, opener);
          }}
          onCancel={() => {
            setCompose(null);
          }}
        />
      )}
    </div>
  );
}

function FileBlock({
  file,
  open,
  reviewed,
  committed,
  emptyNote,
  onToggleOpen,
  onToggleReviewed,
  aiCtx,
}: {
  file: DiffFile;
  /** Its changes are already in commits. */
  committed: boolean;
  emptyNote?: string;
  open: boolean;
  reviewed: boolean;
  onToggleOpen: () => void;
  onToggleReviewed: () => void;
  aiCtx?: DiffAiCtx;
}): React.ReactElement {
  return (
    <div
      data-id={`diff-file-${file.path}`}
      style={{
        border: `1px solid ${v('line')}`,
        borderRadius: 14,
        background: v('surface'),
        overflow: 'hidden',
        marginBottom: 12,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '8px 12px',
        }}
      >
        <Pressable
          data-id={`reviewed-${file.path}`}
          aria-label={
            reviewed
              ? `Unmark ${file.path} as reviewed`
              : `Mark ${file.path} as reviewed`
          }
          onPress={onToggleReviewed}
          style={{
            width: 22,
            height: 22,
            borderRadius: 6,
            border: `1.5px solid ${reviewed ? v('accent') : v('line')}`,
            background: reviewed ? v('accent') : 'transparent',
            color: v('accentText'),
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          {reviewed ? (
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              aria-hidden="true"
            >
              <path d="M5 12l5 5 9-10" />
            </svg>
          ) : null}
        </Pressable>
        <Pressable
          data-id={`diff-toggle-${file.path}`}
          aria-label={`${open ? 'Collapse' : 'Expand'} ${file.path}`}
          aria-expanded={open}
          onPress={onToggleOpen}
          style={{
            flex: 1,
            minWidth: 0,
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            textAlign: 'left',
            color: v('text'),
          }}
        >
          <span
            style={{
              fontFamily: MONO,
              fontSize: 13,
              flex: 1,
              minWidth: 0,
              overflowWrap: 'anywhere',
            }}
          >
            {file.path}
          </span>
          {file.binary && (
            <span
              data-id={`binary-${file.path}`}
              style={{
                fontSize: 11.5,
                color: v('muted'),
                border: `1px solid ${v('line')}`,
                borderRadius: 6,
                padding: '1px 6px',
              }}
            >
              binary
            </span>
          )}
          {committed && (
            <span
              data-id={`committed-${file.path}`}
              style={{ fontSize: 11.5, color: v('muted') }}
            >
              committed
            </span>
          )}
          {file.status === 'added' && (
            <span style={{ fontSize: 11.5, color: v('ok') }}>new</span>
          )}
          {file.status === 'deleted' && (
            <span style={{ fontSize: 11.5, color: v('del') }}>deleted</span>
          )}
          <span
            style={{
              fontFamily: MONO,
              fontSize: 12.5,
              color: v('ok'),
              whiteSpace: 'nowrap',
            }}
          >{`+${file.added}`}</span>
          <span
            style={{
              fontFamily: MONO,
              fontSize: 12.5,
              color: v('del'),
              whiteSpace: 'nowrap',
            }}
          >{`-${file.removed}`}</span>
        </Pressable>
      </div>
      {open && (
        <div style={{ borderTop: `1px solid ${v('line')}` }}>
          <FileBody
            file={file}
            {...(emptyNote !== undefined ? { emptyNote } : {})}
            {...(aiCtx !== undefined ? { aiCtx } : {})}
          />
        </div>
      )}
    </div>
  );
}

export function CommitModal({
  source,
  paths,
  cwd,
  aiCount,
  onClose,
  onDone,
}: {
  source: { commit: ChangesSource['commit'] };
  paths: string[];
  cwd: string;
  /** Open @ai comments in the files being committed. */
  aiCount: number;
  onClose: () => void;
  onDone: (output: string) => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  const [msg, setMsg] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  return (
    <Modal
      title="Commit changes"
      onClose={onClose}
      width={460}
      data-id="commit-modal"
    >
      <style>{`@media(max-width:600px){
        [data-id=commit-modal]{top:auto!important;left:0!important;bottom:0;width:100%}
        [data-id=commit-modal]>:first-child{width:100%!important;max-width:100%!important;border-radius:20px 20px 0 0;padding-bottom:var(--safe-area-inset-bottom,0px)!important}
        [data-id=commit-message] input{font-size:16px;width:100%;box-sizing:border-box;border-radius:10px;padding:12px;border:1px solid var(--h-line);background:var(--h-bg);color:var(--h-text)}
      }`}</style>
      <div
        style={{
          ...themeVars(mode),
          fontFamily: SANS,
          color: v('text'),
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div
          style={{ fontSize: 13.5, color: v('muted') }}
        >{`${paths.length} file${paths.length === 1 ? '' : 's'} will be committed.`}</div>
        <div
          style={{
            fontFamily: MONO,
            fontSize: 12,
            overflowWrap: 'anywhere',
            maxHeight: 180,
            overflow: 'auto',
          }}
        >
          <strong>{cwd}</strong>
          {paths.map((p) => (
            <div key={p}>{p}</div>
          ))}
        </div>
        {aiCount > 0 && (
          <div
            data-id="commit-ai-warning"
            style={{ fontSize: 13.5, color: v('muted') }}
          >
            {aiWarningText(aiCount)}
          </div>
        )}
        <Input
          data-id="commit-message"
          placeholder="Commit message"
          value={msg}
          onChange={setMsg}
        />
        {error !== null && (
          <div
            data-id="commit-error"
            style={{
              color: v('del'),
              fontSize: 13,
              fontFamily: MONO,
              whiteSpace: 'pre-wrap',
            }}
          >
            {error}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button data-id="commit-cancel" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            data-id="commit-submit"
            style={{ background: v('accent'), color: v('accentText') }}
            disabled={busy || msg.trim() === ''}
            onClick={() => {
              setBusy(true);
              setError(null);
              void source.commit(cwd, paths, msg).then((r) => {
                setBusy(false);
                if (r.ok) onDone(r.out);
                else setError(r.out);
              });
            }}
          >
            {aiCount > 0 ? 'Commit anyway' : 'Commit'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function RepoChanges({
  source,
  cwd,
  scopeTurn,
  running,
  turnsEnabled,
  picker,
  onAskClaudeToCommit,
  repoRoot,
  ai,
  onPrefill,
  agent,
  written,
  work,
  wroteHere,
}: {
  source: ChangesSource;
  /** Files the session wrote (absolute); the This session scope diffs only these. */
  written: string[];
  /** Everything the session changed; the This session scope waits for it. */
  work: WorkState;
  /** The session wrote files in this repo, so This session is the default. */
  wroteHere: boolean;
  /** The repo (or the session cwd inside it) the diffs and commits run in. */
  cwd: string;
  /** The repo's top folder; diff paths are relative to it. */
  repoRoot: string;
  ai?: ChangesAi;
  onPrefill: (text: string) => void;
  scopeTurn?: number;
  running: boolean;
  /** False for a folder of repos: no turn snapshots exist there, only Uncommitted and commits. */
  turnsEnabled: boolean;
  /** Repo pills shown above the scopes (folder of repos only). */
  picker?: React.ReactNode;
  /** `mine`: This session is the scope shown. */
  onAskClaudeToCommit: (mine: boolean) => void;
  /** The session's agent, as named in copy ("Claude", "Codex"). */
  agent: string;
}): React.ReactElement {
  const router = useRouter();
  const [turns, setTurns] = React.useState<number[] | null>(null);
  const [pill, setPill] = React.useState<Pill | null>(null);
  const [sha, setSha] = React.useState<string | null>(null);
  const [commits, setCommits] = React.useState<CommitInfo[] | null>(null);
  const [text, setText] = React.useState<{
    diff: string | null;
    truncated: boolean;
    committed?: string[];
  } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [reviewed, setReviewed] = React.useState<Set<string>>(new Set());
  const [openOverride, setOpenOverride] = React.useState<Map<string, boolean>>(
    new Map(),
  );
  const [reload, setReload] = React.useState(0);
  const listRef = React.useRef<FlatListHandle>(null);

  React.useEffect(() => {
    let alive = true;
    if (!turnsEnabled) {
      setTurns([]);
      setPill((p) => p ?? defaultPill([], wroteHere));
      return;
    }
    source
      .turns(cwd)
      .then((t) => {
        if (!alive) return;
        setTurns(t);
        setPill((p) => p ?? defaultPill(t, wroteHere));
      })
      .catch((e: unknown) => {
        if (!alive) return;
        // Without refs the session still gets its own files, the repo and commits.
        setTurns([]);
        setPill((p) => p ?? defaultPill([], wroteHere));
        setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
    };
    // wroteHere only picks the first pill; a later change must not reset it.
  }, [cwd, source, turnsEnabled]);

  const scope =
    turns === null ||
    pill === null ||
    (pill === 'written' && work === undefined)
      ? null
      : scopeOf(pill, turns, scopeTurn, sha, written);

  React.useEffect(() => {
    if (pill !== 'commit' || commits !== null) return;
    let alive = true;
    source
      .commits(cwd)
      .then((c) => {
        if (alive) setCommits(c);
      })
      .catch((e: unknown) => {
        if (alive) {
          setCommits([]);
          setError(e instanceof Error ? e.message : String(e));
        }
      });
    return () => {
      alive = false;
    };
  }, [pill, commits, cwd, source]);

  const scopeKey =
    scope === null
      ? ''
      : `${JSON.stringify(scope)}${scope.kind === 'written' ? workKey(work) : ''}`;
  React.useEffect(() => {
    if (scope === null) {
      setText(null);
      return;
    }
    let alive = true;
    setText(null);
    setError(null);
    setReviewed(new Set());
    setOpenOverride(new Map());
    source
      .diff(cwd, scope)
      .then((r) => {
        if (alive) setText(r);
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
    };
  }, [scopeKey, cwd, source, reload]);

  const files = React.useMemo(
    () => (text?.diff ? parseUnifiedDiff(text.diff) : []),
    [text],
  );
  const collapsedByDefault =
    files.length > AUTO_EXPAND_FILES || totalLines(files) > AUTO_EXPAND_LINES;
  const isOpen = (f: DiffFile): boolean =>
    openOverride.get(f.path) ?? !collapsedByDefault;
  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  const pills = turns === null ? [] : pillsFor(turns, scopeTurn);
  // Files the session already committed are shown, never committed again.
  const committed = new Set(text?.committed ?? []);
  const open = files.filter((f) => !committed.has(f.path));
  const canCommit = !running && pill !== 'commit' && open.length > 0;
  const missing =
    turns === null || pill !== 'turn' ? null : missingTurn(turns, scopeTurn);

  const openCommit = (): void => {
    const popup = router.openPopup(
      <CommitModal
        source={source}
        paths={commitPaths(open)}
        cwd={cwd}
        aiCount={aiCountFor(commitPaths(open), repoRoot, ai?.scan ?? null)}
        onClose={() => {
          popup.hide();
        }}
        onDone={() => {
          popup.hide();
          setReload((n) => n + 1);
        }}
      />,
      { mode: 'transient' },
    );
  };

  let body: React.ReactElement;
  let isList = false;
  if (error !== null && text === null) {
    body = (
      <div
        data-id="changes-error"
        style={{ padding: 24, color: v('del'), fontFamily: MONO, fontSize: 13 }}
      >
        {error}
      </div>
    );
  } else if (missing !== null) {
    body = (
      <div
        data-id="changes-no-snapshot"
        style={{ padding: 24, color: v('muted') }}
      >
        {`No snapshot for turn ${missing}, so its changes cannot be shown. Whole session and All uncommitted still work.`}
      </div>
    );
  } else if (scope === null && pill === 'commit') {
    body = (
      <div style={{ padding: '4px 0' }}>
        {commits === null && (
          <div style={{ color: v('muted'), padding: 16 }}>
            Loading commits...
          </div>
        )}
        {commits?.length === 0 && (
          <div
            data-id="changes-no-commits"
            style={{ color: v('muted'), padding: 16 }}
          >
            No commits yet.
          </div>
        )}
        {commits?.map((c) => (
          <Pressable
            key={c.sha}
            data-id={`commit-row-${c.sha.slice(0, 7)}`}
            aria-label={`Show commit ${c.sha.slice(0, 7)}`}
            onPress={() => {
              setSha(c.sha);
            }}
            style={{
              display: 'flex',
              width: '100%',
              gap: 12,
              padding: '10px 4px',
              borderBottom: `1px solid ${v('line')}`,
              textAlign: 'left',
              color: v('text'),
              alignItems: 'baseline',
            }}
          >
            <span
              style={{ fontFamily: MONO, fontSize: 12.5, color: v('muted') }}
            >
              {c.sha.slice(0, 7)}
            </span>
            <span style={{ flex: 1, minWidth: 0, fontSize: 14 }}>
              {c.subject}
            </span>
            <span style={{ fontSize: 12.5, color: v('muted') }}>
              {c.author}
            </span>
          </Pressable>
        ))}
      </div>
    );
  } else if (text === null) {
    body = (
      <div data-id="changes-loading" style={{ padding: 24, color: v('muted') }}>
        Loading changes...
      </div>
    );
  } else if (text.diff === null) {
    body = (
      <div data-id="changes-not-git" style={{ padding: 24, color: v('muted') }}>
        Not a git repository
      </div>
    );
  } else if (files.length === 0) {
    body = (
      <div data-id="changes-empty" style={{ padding: 24, color: v('muted') }}>
        {pill === 'written'
          ? changesEmptyText(work, written.length > 0, agent)
          : 'No changes in this scope.'}
      </div>
    );
  } else {
    isList = true;
    body = (
      <FlatList
        data-id="changes-files"
        listRef={listRef}
        data={files}
        keyExtractor={(f) => f.path}
        top={
          <>
            {text.truncated && (
              <div
                data-id="changes-truncated"
                style={{
                  padding: '8px 12px',
                  marginBottom: 12,
                  borderRadius: 10,
                  background: v('raised'),
                  color: v('muted'),
                  fontSize: 13,
                }}
              >
                {pill === 'written'
                  ? 'This change is very large, so the lines of its longest files are left out.'
                  : 'This diff is very large, so only the first 2 MB is shown.'}
              </div>
            )}
            {collapsedByDefault && (
              <div
                data-id="changes-collapsed-note"
                style={{
                  padding: '4px 0 12px',
                  color: v('muted'),
                  fontSize: 13,
                }}
              >
                Large change: files start collapsed. Open the ones you want to
                read.
              </div>
            )}
          </>
        }
        renderItem={({ item }) => (
          <FileBlock
            file={item}
            open={isOpen(item)}
            reviewed={reviewed.has(item.path)}
            committed={committed.has(item.path)}
            {...(text.truncated && pill === 'written'
              ? {
                  emptyNote:
                    'Its lines are left out: this change is very large.',
                }
              : {})}
            onToggleOpen={() => {
              setOpenOverride((m) => new Map(m).set(item.path, !isOpen(item)));
            }}
            {...(ai !== undefined
              ? { aiCtx: { ai, repoRoot, onPrefill } }
              : {})}
            onToggleReviewed={() => {
              setReviewed((s) => {
                const n = new Set(s);
                if (n.has(item.path)) n.delete(item.path);
                else n.add(item.path);
                return n;
              });
            }}
          />
        )}
        bottom={<div style={{ height: 'var(--h-pad-bottom, 0px)' }} />}
      />
    );
  }

  return (
    <div
      data-id="changes-view"
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        maxWidth: 980,
        margin: '0 auto',
        padding: '16px 24px 0',
        boxSizing: 'border-box',
      }}
    >
      {picker}
      {!turnsEnabled && (
        <div
          data-id="changes-no-turns"
          style={{ paddingBottom: 10, fontSize: 13, color: v('muted') }}
        >
          {scopeTurn !== undefined
            ? `Turn ${scopeTurn} has no snapshot: this session runs in a folder of repos, where turn snapshots and Undo are not kept.`
            : 'This session runs in a folder of repos, so turn snapshots and Undo are not kept.'}
        </div>
      )}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 10,
          paddingBottom: 12,
        }}
      >
        <div
          data-id="changes-pills"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 8,
            flex: '1 1 320px',
          }}
        >
          {pills.map((p) => (
            <Pressable
              key={p.id}
              data-id={`scope-${p.id}`}
              aria-label={p.label}
              aria-pressed={pill === p.id}
              onPress={() => {
                setPill(p.id);
              }}
              style={pillStyle(pill === p.id)}
            >
              {p.label}
            </Pressable>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <Button
            data-id="ask-claude-commit"
            variant="ghost"
            disabled={!canCommit}
            onClick={() => {
              onAskClaudeToCommit(pill === 'written');
            }}
          >
            Ask {agent} to commit
          </Button>
          <Button
            data-id="commit-open"
            disabled={!canCommit}
            onClick={openCommit}
          >
            Commit...
          </Button>
          {running && (
            <span
              data-id="commit-wait"
              style={{ alignSelf: 'center', fontSize: 12.5, color: v('muted') }}
            >
              Commit is available when {agent} finishes.
            </span>
          )}
        </div>
      </div>
      {files.length > 0 && (
        <div
          data-id="changes-summary"
          style={{
            display: 'flex',
            gap: 12,
            alignItems: 'baseline',
            paddingBottom: 12,
            fontSize: 13.5,
            color: v('muted'),
          }}
        >
          <span>{`${files.length} file${files.length === 1 ? '' : 's'}`}</span>
          <span
            style={{ fontFamily: MONO, color: v('ok') }}
          >{`+${added}`}</span>
          <span
            style={{ fontFamily: MONO, color: v('del') }}
          >{`-${removed}`}</span>
          <span>{`${reviewed.size} of ${files.length} reviewed`}</span>
          {files.length > open.length && (
            <span data-id="changes-committed">{`${files.length - open.length} committed`}</span>
          )}
        </div>
      )}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {pill === 'commit' && scope !== null && (
          <div style={{ paddingBottom: 8 }}>
            <Button
              data-id="commit-pick-another"
              variant="ghost"
              onClick={() => {
                setSha(null);
              }}
            >
              Choose another commit
            </Button>
          </div>
        )}
        {isList ? (
          body
        ) : (
          <ScrollView data-id="changes-scroll">
            {body}
            <div style={{ height: 'var(--h-pad-bottom, 0px)' }} />
          </ScrollView>
        )}
      </div>
    </div>
  );
}

export interface RepoChoice {
  root: string;
  touched: number;
  dirty: number;
}

/** The repos the session wrote to; with `all`, also the ones only others changed. */
export function shownRepos(repos: RepoChoice[], all: boolean): RepoChoice[] {
  return all ? repos : repos.filter((r) => r.touched > 0);
}

export type ChangesRepos =
  | { kind: 'single'; root: string }
  | { kind: 'multi'; repos: RepoChoice[]; partial: boolean };

/** The repo's folder name, with its parent when two picked repos share a name. */
export function repoLabel(root: string, all: string[]): string {
  const parts = root.split('/').filter(Boolean);
  const name = parts[parts.length - 1] ?? root;
  const clash =
    all.filter((r) => r !== root && r.split('/').filter(Boolean).pop() === name)
      .length > 0;
  return clash && parts.length > 1
    ? `${parts[parts.length - 2]}/${name}`
    : name;
}

/**
 * The text "Ask Claude to commit" puts in the composer; names the repo in a folder of
 * repos. `mine`: the This session scope is shown, so other sessions' edits stay out.
 */
export function askCommitText(repo: string | null, mine = false): string {
  if (mine)
    return `Commit only the files you changed${repo === null ? '' : ` in ${repo}`} in this session, with a clear message.`;
  return repo === null
    ? ASK_COMMIT_TEXT
    : `Commit the uncommitted changes in ${repo} with a clear message.`;
}

export function ChangesView({
  sessionId,
  source: given,
  cwd,
  repos,
  scopeTurn,
  running,
  onAskClaudeToCommit,
  ai,
  onPrefill,
  agent = 'Claude',
  written = [],
  work = null,
}: {
  sessionId: string;
  /** Files the session itself wrote (absolute): the This session scope and the repo list. */
  written?: string[];
  /** Everything the session changed; undefined while it is looked up. */
  work?: WorkState;
  /** Where diffs, turns and commits come from; defaults to this computer. */
  source?: ChangesSource;
  cwd: string;
  /** The session's @ai comments; absent means no @ai actions. */
  ai?: ChangesAi;
  /** Fill the composer (and switch to Chat) with this text. */
  onPrefill: (text: string) => void;
  /** null while the repos are being looked up. */
  repos: ChangesRepos | null;
  scopeTurn?: number;
  /** A turn is running or queued: committing now would race Claude's writes. */
  running: boolean;
  /** Switch to Chat and prefill the composer with this text. */
  onAskClaudeToCommit: (text: string) => void;
  /** The session's agent, as named in copy; absent: Claude. */
  agent?: string;
}): React.ReactElement {
  const [picked, setPicked] = React.useState<string | null>(null);
  const [allRepos, setAllRepos] = React.useState(false);
  const source = React.useMemo(
    () => given ?? localChangesSource(sessionId, cwd),
    [given, sessionId, cwd],
  );
  const wrap = (child: React.ReactNode): React.ReactElement => (
    <div
      data-id="changes-view"
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        maxWidth: 980,
        margin: '0 auto',
        padding: '16px 24px 0',
        boxSizing: 'border-box',
      }}
    >
      {child}
    </div>
  );
  if (repos === null) {
    return wrap(
      <div data-id="changes-loading" style={{ padding: 24, color: v('muted') }}>
        Loading changes...
      </div>,
    );
  }
  if (repos.kind === 'single') {
    return (
      <RepoChanges
        source={source}
        cwd={cwd}
        repoRoot={repos.root}
        {...(ai !== undefined ? { ai } : {})}
        onPrefill={onPrefill}
        running={running}
        agent={agent}
        written={written}
        work={work}
        wroteHere={written.length > 0 || (work?.files.length ?? 0) > 0}
        turnsEnabled
        {...(scopeTurn !== undefined ? { scopeTurn } : {})}
        onAskClaudeToCommit={(mine) => {
          onAskClaudeToCommit(askCommitText(null, mine));
        }}
      />
    );
  }
  const shown = shownRepos(repos.repos, allRepos);
  const others = repos.repos.length - shownRepos(repos.repos, false).length;
  const othersToggle =
    others > 0 ? (
      <Pressable
        data-id="changes-other-repos"
        aria-label={
          allRepos
            ? 'Hide repos this session did not change'
            : 'Show repos this session did not change'
        }
        aria-pressed={allRepos}
        onPress={() => {
          setAllRepos((a) => !a);
        }}
        style={{
          ...pillStyle(false),
          height: 30,
          fontSize: 13,
          color: v('muted'),
          borderStyle: 'dashed',
        }}
      >
        {allRepos ? 'Hide other repos' : `Other repos with changes (${others})`}
      </Pressable>
    ) : null;
  if (shown.length === 0) {
    return wrap(
      <div
        data-id="changes-no-repos"
        style={{
          padding: 24,
          color: v('muted'),
          lineHeight: 1.5,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-start',
          gap: 12,
        }}
      >
        {repos.partial && repos.repos.length === 0
          ? 'This folder is not a git repository, and the search for repos in it ran out of time before it found any.'
          : work != null && work.commands > 0
            ? `This folder is not a git repository. ${changesEmptyText(work, false, agent)}`
            : `This folder is not a git repository, and ${agent} has not changed files in a repo in it.`}
        {othersToggle}
      </div>,
    );
  }
  const roots = shown.map((r) => r.root);
  const root = picked !== null && roots.includes(picked) ? picked : roots[0];
  const current = shown.find((r) => r.root === root);
  const picker = (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        paddingBottom: 12,
      }}
    >
      <div
        data-id="changes-repos"
        style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}
      >
        {shown.map((r) => {
          const on = r.root === root;
          // This session's files in the repo; for a repo it never touched, everyone's.
          const count = r.touched > 0 ? r.touched : r.dirty;
          return (
            <Pressable
              key={r.root}
              data-id={`changes-repo-${repoLabel(r.root, roots)}`}
              aria-label={
                r.touched > 0
                  ? `Show changes in ${r.root}: ${r.touched} files this session wrote`
                  : `Show changes in ${r.root}: ${r.dirty} uncommitted, none from this session`
              }
              aria-pressed={on}
              onPress={() => {
                setPicked(r.root);
              }}
              style={{ ...pillStyle(on), height: 30, fontSize: 13, gap: 6 }}
            >
              <span>{repoLabel(r.root, roots)}</span>
              {count > 0 && (
                <span
                  style={{
                    fontSize: 11.5,
                    color: on ? v('accent') : v('muted'),
                  }}
                >
                  {count}
                </span>
              )}
            </Pressable>
          );
        })}
        {othersToggle}
      </div>
      <div
        data-id="changes-repo-path"
        style={{
          fontFamily: MONO,
          fontSize: 12,
          color: v('muted'),
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
        title={root}
      >
        {root}
        {repos.partial && (
          <span> · stopped looking for more repos after 5 s</span>
        )}
      </div>
    </div>
  );
  return (
    <RepoChanges
      key={root}
      source={source}
      cwd={root}
      repoRoot={root}
      {...(ai !== undefined ? { ai } : {})}
      onPrefill={onPrefill}
      running={running}
      agent={agent}
      written={written}
      work={work}
      wroteHere={(current?.touched ?? 0) > 0}
      turnsEnabled={false}
      picker={picker}
      {...(scopeTurn !== undefined ? { scopeTurn } : {})}
      onAskClaudeToCommit={(mine) => {
        onAskClaudeToCommit(askCommitText(root, mine));
      }}
    />
  );
}
