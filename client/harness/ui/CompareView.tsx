// The compare view, shared by the desktop page ('compare/:a/:b') and the phone
// (':computerId/compare/:a/:b'): two members of a fork family side by side (title,
// status, summary, stats since the fork point, previews of changed assets, the other
// files), "Diff A against B", and Keep A / Keep B. Below 700 px a TabPicker switches
// A | B and the actions sit in a bar at the bottom. Refreshed on focus and every 10 s
// while either side is busy. All data goes through a ForksApi. On the phone files are
// plain rows that open the phone's file view (ruling 16). Design:
// docs/superpowers/specs/2026-12-20-harness-ui-forks-design.md (rulings 10 to 13).
import React from 'react';
import {
  Button,
  Modal,
  Pressable,
  ScrollView,
  TabPicker,
} from 'ugly-app/client';
import type {
  ForkCompare,
  ForkDiff,
  ForkFile,
  ForkRecord,
  ForkSide,
} from '../../../shared/harness/forks';
import { harnessLabel } from '../../../shared/harness/harnessRoute';
import type { HarnessKind } from '../../../shared/harness/types';
import { useRouter } from '../../router';
import { assetKind, type AssetKind } from '../assets/sessionAssets';
import { AUTO_EXPAND_FILES, AUTO_EXPAND_LINES, FileBody } from './ChangesView';
import {
  busyIds,
  cwdFor,
  keepBlockedReason,
  keepBody,
  keepCount,
  keepTitle,
  keptFolder,
  MARK_TEXT,
  previewable,
  restFiles,
  settled,
  SETTLED_TEXT,
  sideMark,
  keptText,
  statsLine,
  type KeepLeft,
  type SideLabel,
  type SideMark,
} from './compareModel';
import { parseUnifiedDiff, type DiffFile } from './diffModel';
import { FileLink, fileTarget, useOpenFile } from './FileLink';
import { PreviewBody, usePreview } from './FilePreview';
import type { ForksApi, SideRef } from './forksApi';
import type { LiveStatus } from './homeModel';
import { HtmlPreview } from './HtmlPreview';
import { useMediaQuery } from './sessionFrame';
import { MONO, SANS, themeVars, useHarnessMode, v } from './theme';
import { documentLooking } from './sessionController';
import { watchSeen } from './watchSeen';

const REFRESH_MS = 10_000;
const FOCUS_DEDUPE_MS = 1_000;
const NARROW = '(max-width: 699px)';

/** A session to open from compare. */
export interface CompareTarget {
  sessionId: string;
  cwd: string;
  harness: HarnessKind;
  /** A turn 0 fork may have no transcript yet: open it as a new session. */
  isNew: boolean;
}

/** Phone only: opens a changed file of one side in the phone's file view. */
type OpenFile = (side: ForkSide, abs: string) => void;

interface Loaded {
  cmp: ForkCompare;
  records: ForkRecord[];
  live: LiveStatus[];
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'error'; text: string }
  | { kind: 'ready'; data: Loaded };

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Compare data, fork records and live statuses; refetched on focus and while busy. */
function useCompare(
  api: ForksApi,
  a: string,
  b: string,
  acwd: string | undefined,
  bcwd: string | undefined,
): {
  state: LoadState;
  refs: { a: SideRef; b: SideRef } | null;
  refresh: () => void;
} {
  const [state, setState] = React.useState<LoadState>({ kind: 'loading' });
  const [refs, setRefs] = React.useState<{ a: SideRef; b: SideRef } | null>(
    null,
  );
  const [tick, setTick] = React.useState(0);
  /** The sides that are forks, comma-joined so a refresh keeps the same value. */
  const [forkSides, setForkSides] = React.useState('');
  const refresh = React.useCallback(() => {
    setTick((n) => n + 1);
  }, []);

  React.useEffect(() => {
    let alive = true;
    const isAlive = (): boolean => alive;
    void (async () => {
      try {
        const { records, live } = await api.list(a);
        // A fork shown here counts as looked at: Home's "Fork finished" row goes.
        if (isAlive())
          setForkSides(
            [a, b].filter((id) => records.some((r) => r.forkId === id)).join(),
          );
        // The computer finds a phone's folders itself, and says when it cannot.
        const unknown = api.resolvesFolders ? '' : null;
        const ac = acwd ?? cwdFor(a, records) ?? unknown;
        const bc = bcwd ?? cwdFor(b, records) ?? unknown;
        if (ac === null || bc === null) {
          if (isAlive())
            setState({
              kind: 'error',
              text: 'This link is missing a folder. Open Compare from the forks list.',
            });
          return;
        }
        const r = {
          a: { sessionId: a, cwd: ac },
          b: { sessionId: b, cwd: bc },
        };
        const cmp = await api.compare(r);
        if (!isAlive()) return;
        setRefs(r);
        // An error on a refresh keeps what the page already shows.
        if ('error' in cmp)
          setState((prev) =>
            prev.kind === 'ready' ? prev : { kind: 'error', text: cmp.error },
          );
        else setState({ kind: 'ready', data: { cmp, records, live } });
      } catch (e) {
        console.error('compare: loading failed', e);
        // A failed refresh keeps what the page already shows.
        if (isAlive())
          setState((prev) =>
            prev.kind === 'ready' ? prev : { kind: 'error', text: errText(e) },
          );
      }
    })();
    return () => {
      alive = false;
    };
  }, [api, a, b, acwd, bcwd, tick]);

  React.useEffect(() => {
    if (forkSides === '') return;
    return watchSeen({
      ids: forkSides.split(','),
      looking: documentLooking,
      turnEnds: () => api.turnEnds(a),
      mark: (id, at) => {
        api.markSeen(id, at);
      },
    });
  }, [api, a, forkSides]);

  const busy =
    state.kind === 'ready' &&
    busyIds(state.data.live).some((id) => id === a || id === b);

  React.useEffect(() => {
    let last = 0;
    const onBack = (): void => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - last < FOCUS_DEDUPE_MS) return;
      last = now;
      refresh();
    };
    window.addEventListener('focus', onBack);
    document.addEventListener('visibilitychange', onBack);
    const timer = busy
      ? setInterval(() => {
          if (document.visibilityState === 'visible') refresh();
        }, REFRESH_MS)
      : null;
    return () => {
      window.removeEventListener('focus', onBack);
      document.removeEventListener('visibilitychange', onBack);
      if (timer !== null) clearInterval(timer);
    };
  }, [busy, refresh]);

  return { state, refs, refresh };
}

function markColor(m: SideMark): string {
  if (m === 'needs_you') return v('warn');
  if (m === 'working') return v('ok');
  return v('line');
}

function fileName(p: string): string {
  return p.slice(p.lastIndexOf('/') + 1);
}

// ---- Previews ----

const KIND_LABEL: Partial<Record<AssetKind, string>> = {
  image: 'Image',
  video: 'Video',
  markdown: 'Markdown',
  html: 'HTML',
  pdf: 'PDF',
};

/** What a tile shows when it has no picture: the kind, quietly. */
function KindLabel({ kind }: { kind: AssetKind }): React.ReactElement {
  return (
    <span
      style={{
        fontSize: 11.5,
        fontWeight: 500,
        letterSpacing: 0.4,
        color: v('muted'),
        textTransform: 'uppercase',
      }}
    >
      {KIND_LABEL[kind] ?? 'File'}
    </span>
  );
}

function TileBody({ f }: { f: ForkFile }): React.ReactElement {
  const kind = assetKind(f.path);
  if (kind === 'image') return <ImageTile f={f} />;
  if (kind === 'markdown') return <MarkdownTile f={f} />;
  if (kind === 'html') return <HtmlTile f={f} />;
  return <KindLabel kind={kind} />;
}

function ImageTile({ f }: { f: ForkFile }): React.ReactElement {
  const pv = usePreview(f.abs, 'image', 0);
  if (pv?.type !== 'image') return <KindLabel kind="image" />;
  return (
    <img
      data-id="file-preview-image"
      alt=""
      src={pv.url}
      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
    />
  );
}

function MarkdownTile({ f }: { f: ForkFile }): React.ReactElement {
  const pv = usePreview(f.abs, 'markdown', 4096);
  if (pv?.type !== 'text') return <KindLabel kind="markdown" />;
  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        padding: 10,
        fontSize: 12,
        overflow: 'hidden',
        background: v('surface'),
      }}
    >
      <PreviewBody path={f.abs} pv={pv} lines={10} />
    </div>
  );
}

/** The page itself, scaled down; taps go to the tile, not the page. */
function HtmlTile({ f }: { f: ForkFile }): React.ReactElement {
  const pv = usePreview(f.abs, 'html', 262_144);
  if (pv?.type !== 'text') return <KindLabel kind="html" />;
  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        width: '200%',
        height: '200%',
        transform: 'scale(0.5)',
        transformOrigin: '0 0',
        pointerEvents: 'none',
        display: 'flex',
        background: v('surface'),
      }}
    >
      <HtmlPreview path={f.abs} html={pv.text} />
    </div>
  );
}

function PreviewTile({
  f,
  cwd,
  label,
}: {
  f: ForkFile;
  cwd: string;
  label: SideLabel;
}): React.ReactElement {
  const open = useOpenFile(cwd);
  const mod = React.useRef<ReturnType<typeof fileTarget>>('popup');
  return (
    <div
      style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}
      onClickCapture={(e) => {
        mod.current = fileTarget(e);
      }}
    >
      <Pressable
        data-id={`compare-preview-${label.toLowerCase()}-${f.path}`}
        aria-label={`Preview ${f.path} in ${label}`}
        onPress={() => {
          const m = mod.current;
          mod.current = 'popup';
          open(f.abs, m);
        }}
        style={{
          position: 'relative',
          aspectRatio: '4 / 3',
          borderRadius: 12,
          overflow: 'hidden',
          background: v('raised'),
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <TileBody f={f} />
      </Pressable>
      <div
        title={f.path}
        style={{
          fontSize: 12,
          color: v('muted'),
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {f.kind === 'added' ? 'new · ' : ''}
        {fileName(f.path)}
      </div>
    </div>
  );
}

function FileRow({
  f,
  cwd,
  label,
  onOpenFile,
}: {
  f: ForkFile;
  cwd: string;
  label: SideLabel;
  /** Phone: the row opens the file there. */
  onOpenFile?: (abs: string) => void;
}): React.ReactElement {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        minHeight: onOpenFile !== undefined ? 44 : 30,
        fontSize: 13,
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        {f.kind === 'deleted' ? (
          <span
            title={f.path}
            style={{
              display: 'block',
              fontFamily: MONO,
              fontSize: '0.92em',
              color: v('muted'),
              textDecoration: 'line-through',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {f.path}
          </span>
        ) : f.outside === true ? (
          // The phone may read only the session's own folder.
          <span
            data-id={`compare-file-text-${label.toLowerCase()}-${f.path}`}
            title={f.path}
            style={{
              display: 'block',
              fontFamily: MONO,
              fontSize: '0.92em',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {f.path}
          </span>
        ) : onOpenFile !== undefined ? (
          <Pressable
            data-id={`compare-file-${label.toLowerCase()}-${f.path}`}
            aria-label={`Open ${f.path} in ${label}`}
            onPress={() => {
              onOpenFile(f.abs);
            }}
            style={{
              display: 'flex',
              alignItems: 'center',
              minHeight: 44,
              color: v('accent'),
              textAlign: 'left',
            }}
          >
            <span
              style={{
                fontFamily: MONO,
                fontSize: '0.92em',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {f.path}
            </span>
          </Pressable>
        ) : (
          <FileLink path={f.abs} cwd={cwd} label={f.path} row />
        )}
      </div>
      {f.kind !== 'modified' && (
        <span
          style={{
            fontSize: 11.5,
            color: f.kind === 'added' ? v('ok') : v('del'),
            flexShrink: 0,
          }}
        >
          {f.kind === 'added' ? 'new' : 'deleted'}
        </span>
      )}
      <span
        style={{
          fontFamily: MONO,
          fontSize: 12,
          color: v('muted'),
          whiteSpace: 'nowrap',
          flexShrink: 0,
        }}
      >{`+${f.added} -${f.removed}`}</span>
    </div>
  );
}

// ---- A column ----

function Column({
  label,
  side,
  live,
  harness,
  onOpen,
  onOpenFile,
}: {
  label: SideLabel;
  side: ForkSide;
  live: LiveStatus | undefined;
  harness: HarnessKind;
  onOpen: () => void;
  onOpenFile?: OpenFile;
}): React.ReactElement {
  const id = label.toLowerCase();
  const mark = sideMark(side, live);
  // The phone lists every file; its previews are the file view (ruling 16).
  const previews = onOpenFile !== undefined ? [] : previewable(side.files);
  const rest = restFiles(side.files, previews);
  const title =
    side.gone === true
      ? 'Deleted session'
      : side.title.trim() === ''
        ? 'Untitled session'
        : side.title;
  return (
    <section
      data-id={`compare-col-${id}`}
      aria-label={`${label}: ${title}`}
      style={{
        flex: 1,
        minWidth: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
        padding: 18,
        borderRadius: 18,
        background: v('surface'),
        boxShadow: 'var(--h-shadow)',
        boxSizing: 'border-box',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span
          aria-hidden="true"
          style={{
            width: 26,
            height: 26,
            borderRadius: 13,
            background: v('accentSoft'),
            color: v('accent'),
            fontSize: 13,
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          {label}
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            data-id={`compare-title-${id}`}
            title={title}
            style={{
              fontSize: 15,
              fontWeight: 600,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {title}
          </div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 12,
              color: v('muted'),
            }}
          >
            <span
              data-id={`compare-status-${id}`}
              data-mark={mark}
              aria-hidden="true"
              style={{
                width: 7,
                height: 7,
                borderRadius: 4,
                background: markColor(mark),
                flexShrink: 0,
              }}
            />
            <span>
              {MARK_TEXT[mark]}
              {side.status === 'source' ? ' · original' : ''}
              {harness === 'codex' ? ` · ${harnessLabel(harness)}` : ''}
            </span>
          </div>
        </div>
        <Button
          data-id={`compare-open-${id}`}
          aria-label={`Open ${label}`}
          variant="ghost"
          style={{
            height: onOpenFile !== undefined ? 44 : 32,
            borderRadius: onOpenFile !== undefined ? 22 : 16,
            padding: '0 14px',
            fontSize: 13,
            background: v('raised'),
            color: v('text'),
            flexShrink: 0,
          }}
          onClick={onOpen}
        >
          Open
        </Button>
      </div>
      <div
        data-id={`compare-summary-${id}`}
        style={{
          fontSize: 14,
          lineHeight: 1.5,
          color: side.summary === '' ? v('muted') : v('text'),
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
        }}
      >
        {side.summary === '' ? 'No reply since the fork point.' : side.summary}
      </div>
      <div
        data-id={`compare-stats-${id}`}
        style={{ fontSize: 12.5, color: v('muted'), fontFamily: MONO }}
      >
        {statsLine(side)}
      </div>
      {side.baseNote !== undefined && (
        <div
          data-id={`compare-base-note-${id}`}
          style={{
            fontSize: 12.5,
            color: v('muted'),
            background: v('raised'),
            borderRadius: 10,
            padding: '6px 10px',
          }}
        >
          {side.baseNote}
        </div>
      )}
      {previews.length > 0 && (
        <div
          data-id={`compare-previews-${id}`}
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))',
            gap: 10,
          }}
        >
          {previews.map((f) => (
            <PreviewTile key={f.path} f={f} cwd={side.cwd} label={label} />
          ))}
        </div>
      )}
      {rest.length > 0 && (
        <div
          data-id={`compare-files-${id}`}
          style={{ display: 'flex', flexDirection: 'column' }}
        >
          {rest.map((f) => (
            <FileRow
              key={f.path}
              f={f}
              cwd={side.cwd}
              label={label}
              {...(onOpenFile !== undefined
                ? {
                    onOpenFile: (abs: string) => {
                      onOpenFile(side, abs);
                    },
                  }
                : {})}
            />
          ))}
        </div>
      )}
      {side.fileCount !== undefined && side.fileCount > side.files.length && (
        <div
          data-id={`compare-more-files-${id}`}
          style={{ fontSize: 12.5, color: v('muted') }}
        >
          {`${side.fileCount - side.files.length} more not listed here`}
        </div>
      )}
    </section>
  );
}

// ---- Diff popup ----

function DiffFileCard({
  file,
  defaultOpen,
}: {
  file: DiffFile;
  defaultOpen: boolean;
}): React.ReactElement {
  const [open, setOpen] = React.useState(defaultOpen);
  return (
    <div
      data-id={`compare-diff-file-${file.path}`}
      style={{
        borderRadius: 12,
        background: v('surface'),
        border: `1px solid ${v('line')}`,
        overflow: 'hidden',
      }}
    >
      <Pressable
        data-id={`compare-diff-toggle-${file.path}`}
        aria-label={`${open ? 'Collapse' : 'Expand'} ${file.path}`}
        aria-expanded={open}
        onPress={() => {
          setOpen((o) => !o);
        }}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '8px 12px',
          color: v('text'),
          textAlign: 'left',
        }}
      >
        <span
          style={{
            flex: 1,
            minWidth: 0,
            fontFamily: MONO,
            fontSize: 13,
            overflowWrap: 'anywhere',
          }}
        >
          {file.path}
        </span>
        <span style={{ fontFamily: MONO, fontSize: 12.5, color: v('ok') }}>
          {`+${file.added}`}
        </span>
        <span style={{ fontFamily: MONO, fontSize: 12.5, color: v('del') }}>
          {`-${file.removed}`}
        </span>
      </Pressable>
      {open && (
        <div style={{ borderTop: `1px solid ${v('line')}` }}>
          <FileBody file={file} />
        </div>
      )}
    </div>
  );
}

function DiffPopup({
  api,
  a,
  b,
  onClose,
}: {
  api: ForksApi;
  a: SideRef;
  b: SideRef;
  onClose: () => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  const [res, setRes] = React.useState<ForkDiff | { error: string } | null>(
    null,
  );
  React.useEffect(() => {
    let alive = true;
    api
      .diff({ a, b })
      .then((r) => {
        if (alive) setRes(r);
      })
      .catch((e: unknown) => {
        console.error('compare: diff failed', e);
        if (alive) setRes({ error: errText(e) });
      });
    return () => {
      alive = false;
    };
  }, [api, a, b]);
  const files = React.useMemo(
    () => (res !== null && 'text' in res ? parseUnifiedDiff(res.text) : []),
    [res],
  );
  // The Changes view's rule: a large diff starts collapsed.
  const collapsed =
    files.length > AUTO_EXPAND_FILES ||
    files.reduce((n, f) => n + f.added + f.removed, 0) > AUTO_EXPAND_LINES;
  return (
    <Modal
      title="A against B"
      onClose={onClose}
      width="min(1000px, calc(100vw - 2rem))"
      data-id="compare-diff"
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
        {res === null && (
          <div style={{ color: v('muted'), fontSize: 13.5 }}>Loading...</div>
        )}
        {res !== null && 'error' in res && (
          <div
            data-id="compare-diff-error"
            role="alert"
            style={{ color: v('del'), fontSize: 13.5 }}
          >
            {res.error}
          </div>
        )}
        {res !== null &&
          'text' in res &&
          files.length === 0 &&
          !res.truncated && (
            <div data-id="compare-diff-same" style={{ color: v('muted') }}>
              A and B have the same files.
            </div>
          )}
        {res !== null && 'text' in res && res.truncated && (
          <div
            data-id="compare-diff-truncated"
            style={{ color: v('muted'), fontSize: 13 }}
          >
            {api.resolvesFolders
              ? 'Diff cut short. Open it on the computer to see the rest.'
              : 'The diff is too large to show in full.'}
          </div>
        )}
        {collapsed && (
          <div
            data-id="compare-diff-collapsed-note"
            style={{ color: v('muted'), fontSize: 13 }}
          >
            Large change: files start collapsed. Open the ones you want to read.
          </div>
        )}
        {files.map((f) => (
          <DiffFileCard key={f.path} file={f} defaultOpen={!collapsed} />
        ))}
      </div>
    </Modal>
  );
}

// ---- Keep popup ----

type KeepStep =
  | { kind: 'confirm'; error: string | null; busy: boolean }
  | { kind: 'left'; left: KeepLeft };

function KeepPopup({
  label,
  body,
  onKeep,
  onOpen,
  onClose,
}: {
  label: SideLabel;
  body: string;
  /** Runs Keep; resolves to what Keep left alone (or throws its error). */
  onKeep: () => Promise<KeepLeft>;
  onOpen: () => void;
  onClose: () => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  const [step, setStep] = React.useState<KeepStep>({
    kind: 'confirm',
    error: null,
    busy: false,
  });
  const go = (): void => {
    if (step.kind !== 'confirm' || step.busy) return;
    setStep({ kind: 'confirm', error: null, busy: true });
    onKeep()
      .then((left) => {
        if (left.total === 0 && left.folders.length === 0) onOpen();
        else setStep({ kind: 'left', left });
      })
      .catch((e: unknown) => {
        setStep({ kind: 'confirm', error: errText(e), busy: false });
      });
  };
  const done = step.kind === 'left';
  const inFlight = step.kind === 'confirm' && step.busy;
  // While Keep runs the popup stays: closing it would invite a second Keep.
  const close = (): void => {
    if (!inFlight) onClose();
  };
  return (
    <Modal
      title={done ? 'Kept' : keepTitle(label)}
      onClose={done ? onOpen : close}
      width={420}
      data-id="compare-keep-modal"
    >
      <div
        style={{
          ...themeVars(mode),
          fontFamily: SANS,
          color: v('text'),
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        <div
          data-id="compare-keep-body"
          style={{ lineHeight: 1.45, overflowWrap: 'anywhere' }}
        >
          {step.kind === 'left' ? keptText(step.left) : body}
        </div>
        {step.kind === 'confirm' && step.error !== null && (
          <div
            data-id="compare-keep-error"
            role="alert"
            style={{ fontSize: 13.5, color: v('del'), lineHeight: 1.4 }}
          >
            {step.error}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          {done ? (
            <Button
              data-id="compare-keep-open"
              variant="primary"
              onClick={onOpen}
            >
              {`Open ${label}`}
            </Button>
          ) : (
            <>
              <Button
                data-id="compare-keep-cancel"
                variant="ghost"
                disabled={inFlight}
                onClick={close}
              >
                Cancel
              </Button>
              <Button
                data-id="compare-keep-yes"
                variant="primary"
                disabled={step.busy}
                onClick={go}
              >
                {step.busy ? 'Keeping...' : `Keep ${label}`}
              </Button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

// ---- The page ----

function Actions({
  blocked,
  offered,
  onDiff,
  onKeep,
  narrow,
  touch,
}: {
  blocked: string | null;
  /** The sides that can be kept: a deleted session cannot. */
  offered: SideLabel[];
  onDiff: () => void;
  onKeep: (l: SideLabel) => void;
  narrow: boolean;
  /** Phone: finger-sized buttons. */
  touch: boolean;
}): React.ReactElement {
  const pill: React.CSSProperties = {
    height: touch ? 44 : 38,
    borderRadius: touch ? 22 : 19,
    padding: '0 16px',
    fontSize: 14,
    whiteSpace: 'nowrap',
  };
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: narrow ? 'stretch' : 'flex-end',
        gap: 6,
      }}
    >
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <Button
          data-id="compare-diff-open"
          aria-label="Diff A against B"
          variant="ghost"
          style={{
            ...pill,
            background: v('raised'),
            color: v('text'),
            ...(narrow ? { flex: 1 } : {}),
          }}
          onClick={onDiff}
        >
          Diff A against B
        </Button>
        {offered.map((l) => (
          <Button
            key={l}
            data-id={`compare-keep-${l.toLowerCase()}`}
            aria-label={
              blocked === null ? `Keep ${l}` : `Keep ${l}: ${blocked}`
            }
            variant="primary"
            disabled={blocked !== null}
            style={pill}
            onClick={() => {
              onKeep(l);
            }}
          >
            {`Keep ${l}`}
          </Button>
        ))}
      </div>
      {blocked !== null && (
        <div
          data-id="compare-keep-reason"
          style={{
            fontSize: 12.5,
            color: v('muted'),
            textAlign: narrow ? 'center' : 'right',
          }}
        >
          {blocked}
        </div>
      )}
    </div>
  );
}

export function Notice({
  id,
  text,
  children,
}: {
  id: string;
  text: string;
  children?: React.ReactNode;
}): React.ReactElement {
  return (
    <div
      data-id={id}
      style={{
        margin: 'auto',
        maxWidth: 420,
        padding: 24,
        textAlign: 'center',
        color: v('muted'),
        fontSize: 14,
        lineHeight: 1.5,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 12,
      }}
    >
      {text}
      {children}
    </div>
  );
}

function harnessOf(records: ForkRecord[], a: string, b: string): HarnessKind {
  return (
    records.find((r) => r.forkId === a || r.forkId === b)?.harness ?? 'claude'
  );
}

export function CompareView({
  api,
  a,
  b,
  acwd,
  bcwd,
  onOpen,
  onLeave,
  onOpenFile,
}: {
  api: ForksApi;
  a: string;
  b: string;
  acwd?: string;
  bcwd?: string;
  /** `replace`: after Keep, so Back does not return to a settled pair. */
  onOpen: (t: CompareTarget, replace: boolean) => void;
  /** Back while nothing has loaded. */
  onLeave: () => void;
  /** Set on the phone: files are rows that open there, and buttons are finger-sized. */
  onOpenFile?: OpenFile;
}): React.ReactElement {
  const touch = onOpenFile !== undefined;
  const narrow = useMediaQuery(NARROW);
  const [tab, setTab] = React.useState<'a' | 'b'>('a');
  const { state, refs, refresh } = useCompare(api, a, b, acwd, bcwd);
  const keeping = React.useRef(false);
  const data = state.kind === 'ready' ? state.data : null;
  const harness = data !== null ? harnessOf(data.records, a, b) : 'claude';

  const openSession = (
    sessionId: string,
    cwd: string,
    replace = false,
  ): void => {
    const rec = data?.records.find((r) => r.forkId === sessionId);
    onOpen(
      {
        sessionId,
        cwd,
        harness,
        isNew: rec?.sourceTurn === 0 && rec.status === 'active',
      },
      replace,
    );
  };

  const back = (): void => {
    if (refs !== null) openSession(refs.a.sessionId, refs.a.cwd);
    else onLeave();
  };

  const header = (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: narrow ? '10px 14px' : '16px 24px',
        flexWrap: 'wrap',
      }}
    >
      <Button
        data-id="compare-back"
        aria-label="Back to A"
        variant="ghost"
        style={{
          height: touch ? 44 : 36,
          borderRadius: touch ? 22 : 18,
          padding: '0 14px',
          fontSize: 13.5,
          background: v('raised'),
          color: v('text'),
        }}
        onClick={back}
      >
        Back
      </Button>
      <h1
        style={{
          flex: 1,
          margin: 0,
          font: '500 26px var(--font-heading)',
          letterSpacing: '-.035em',
          minWidth: 0,
        }}
      >
        Compare
      </h1>
      {data !== null && !narrow && (
        <ActionsFor
          api={api}
          data={data}
          refs={refs}
          narrow={false}
          touch={touch}
          onDone={openSession}
          refresh={refresh}
          keeping={keeping}
        />
      )}
    </div>
  );

  let body: React.ReactNode;
  if (state.kind === 'loading')
    body = <Notice id="compare-loading" text="Loading..." />;
  else if (state.kind === 'error')
    body = (
      <Notice id="compare-error" text={state.text}>
        <Button
          data-id="compare-retry"
          variant="ghost"
          style={{
            background: v('raised'),
            color: v('text'),
            borderRadius: 22,
            ...(touch ? { minHeight: 44 } : {}),
          }}
          onClick={refresh}
        >
          Try again
        </Button>
      </Notice>
    );
  else {
    const { cmp, live } = state.data;
    const byId = new Map(live.map((l) => [l.sessionId, l]));
    const col = (l: SideLabel): React.ReactElement => {
      const side = l === 'A' ? cmp.a : cmp.b;
      return (
        <Column
          label={l}
          side={side}
          live={byId.get(side.sessionId)}
          harness={harness}
          onOpen={() => {
            openSession(side.sessionId, side.cwd);
          }}
          {...(onOpenFile !== undefined ? { onOpenFile } : {})}
        />
      );
    };
    body = narrow ? (
      <>
        {/* TabPicker hangs 1 px below itself (margin -1): room for it. */}
        <div style={{ flexShrink: 0, paddingBottom: 2 }}>
          <TabPicker
            tabs={['a', 'b']}
            tabDictionary={{
              a: { text: 'A', content: null },
              b: { text: 'B', content: null },
            }}
            selectedTab={tab}
            setSelectedTab={setTab}
          />
        </div>
        <ScrollView data-id="compare-scroll">
          <div style={{ padding: 14 }}>{col(tab === 'a' ? 'A' : 'B')}</div>
        </ScrollView>
      </>
    ) : (
      <ScrollView data-id="compare-scroll">
        <div
          style={{
            display: 'flex',
            gap: 18,
            padding: '4px 24px 24px',
            alignItems: 'flex-start',
          }}
        >
          {col('A')}
          {col('B')}
        </div>
      </ScrollView>
    );
  }

  return (
    <>
      {header}
      {body}
      {data !== null && narrow && (
        <div
          data-id="compare-actions"
          style={{
            flexShrink: 0,
            // The phone's shell already keeps clear of the bottom inset.
            padding: touch
              ? '10px 14px'
              : '10px 14px calc(10px + var(--safe-area-inset-bottom))',
            background: v('surface'),
            boxShadow: 'var(--h-shadow)',
          }}
        >
          <ActionsFor
            api={api}
            data={data}
            refs={refs}
            narrow
            touch={touch}
            onDone={openSession}
            refresh={refresh}
            keeping={keeping}
          />
        </div>
      )}
    </>
  );
}

function ActionsFor({
  api,
  data,
  refs,
  narrow,
  touch,
  onDone,
  refresh,
  keeping,
}: {
  api: ForksApi;
  data: Loaded;
  refs: { a: SideRef; b: SideRef } | null;
  narrow: boolean;
  touch: boolean;
  onDone: (sessionId: string, cwd: string, replace?: boolean) => void;
  refresh: () => void;
  /** Set while a Keep runs on this page: a second one is refused. */
  keeping: { current: boolean };
}): React.ReactElement {
  const router = useRouter();
  const { cmp, live, records } = data;
  const byId = new Map(live.map((l) => [l.sessionId, l]));
  const rootId = records.find((r) =>
    [cmp.a.sessionId, cmp.b.sessionId].includes(r.forkId),
  )?.rootSessionId;
  const blocked =
    settled(cmp.a) || settled(cmp.b)
      ? SETTLED_TEXT
      : keepBlockedReason(
          byId.get(cmp.a.sessionId),
          byId.get(cmp.b.sessionId),
          rootId !== undefined ? byId.get(rootId) : undefined,
        );
  const offered = (['A', 'B'] as const).filter(
    (l) => (l === 'A' ? cmp.a : cmp.b).gone !== true,
  );
  const sideRef = (l: SideLabel): SideRef => {
    const s = l === 'A' ? cmp.a : cmp.b;
    // The same folders Compare read (ruling 10: Keep reads the same trees).
    return (
      (l === 'A' ? refs?.a : refs?.b) ?? { sessionId: s.sessionId, cwd: s.cwd }
    );
  };
  const onDiff = (): void => {
    const pop = router.openPopup(
      <DiffPopup
        api={api}
        a={sideRef('A')}
        b={sideRef('B')}
        onClose={() => {
          pop.hide();
        }}
      />,
      { mode: 'transient' },
    );
  };
  const onKeep = (l: SideLabel): void => {
    if (keeping.current) return;
    const keep = l === 'A' ? cmp.a : cmp.b;
    const otherSide = l === 'A' ? cmp.b : cmp.a;
    const open = (): void => {
      pop.hide();
      onDone(keep.sessionId, keptFolder(keep, otherSide, records), true);
    };
    const pop = router.openPopup(
      <KeepPopup
        label={l}
        body={keepBody({
          label: l,
          // An older computer sends no count of its own.
          count:
            cmp.keep?.[l === 'A' ? 'a' : 'b'] ??
            cmp.changedPaths ??
            keepCount(cmp.a, cmp.b),
          deletes: cmp.keepDeletes?.[l === 'A' ? 'a' : 'b'] ?? 0,
          keep,
          other: otherSide,
          saves: cmp.keep !== undefined,
        })}
        onKeep={async () => {
          if (keeping.current) throw new Error('Keep is already running');
          keeping.current = true;
          try {
            // Fresh records and statuses: Keep may have run elsewhere, or a side
            // started working, since the last refresh.
            const { records: recs, live: now } = await api.list(
              cmp.a.sessionId,
            );
            const ids = [cmp.a.sessionId, cmp.b.sessionId];
            if (
              recs.some((r) => ids.includes(r.forkId) && r.status !== 'active')
            ) {
              refresh();
              throw new Error(SETTLED_TEXT);
            }
            const r = await api
              .keep({
                keep: sideRef(l),
                other: sideRef(l === 'A' ? 'B' : 'A'),
                live: busyIds(now),
              })
              // Also after a lost reply: Keep may have run.
              .finally(refresh);
            if (!r.ok) throw new Error(r.error);
            return {
              paths: r.skipped.map((s) => s.path),
              total: r.skippedCount ?? r.skipped.length,
              folders: r.leftFolders ?? [],
            };
          } finally {
            keeping.current = false;
          }
        }}
        onOpen={open}
        onClose={() => {
          pop.hide();
        }}
      />,
      { mode: 'transient' },
    );
  };
  return (
    <Actions
      blocked={blocked}
      offered={offered}
      onDiff={onDiff}
      onKeep={onKeep}
      narrow={narrow}
      touch={touch}
    />
  );
}
