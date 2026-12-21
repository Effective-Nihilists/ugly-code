// The header's "2 forks" pill: hidden without forks, an accent dot when a fork finished
// a turn you have not looked at. It opens the family's list: status dot, title, Open,
// and Compare (a fork against the session it was forked from). On a fork's own page the
// list starts with the family's root, "Original" (Compare: the root against this page).
import React from 'react';
import { Button, Modal, Pressable } from 'ugly-app/client';
import type { ForkRecord } from '../../../shared/harness/forks';
import { useRouter } from '../../router';
import type { LiveStatus } from './homeModel';
import type { FamilySide } from './useForks';
import { createValueStore, type ValueStore } from './RunningAgents';
import { SANS, themeVars, useHarnessMode, v } from './theme';

export function forksLabel(n: number): string {
  return `${n} ${n === 1 ? 'fork' : 'forks'}`;
}

type ForkMark = 'needs_you' | 'working' | 'new' | 'idle' | 'kept' | 'discarded';

/** What the pill says the family's sessions are; `root` when the open session is a fork. */
export function pillLabel(forks: number, root: boolean): string | null {
  if (forks > 0) return forksLabel(forks);
  return root ? 'Original' : null;
}

export function forkMark(
  f: ForkRecord,
  live: LiveStatus | undefined,
  unseen: boolean,
): ForkMark {
  if (f.status === 'kept') return 'kept';
  if (f.status === 'discarded') return 'discarded';
  return liveMark(live, unseen);
}

function liveMark(live: LiveStatus | undefined, unseen: boolean): ForkMark {
  if (live !== undefined && (live.pending > 0 || live.state === 'needs_you'))
    return 'needs_you';
  if (live?.state === 'running') return 'working';
  return unseen ? 'new' : 'idle';
}

const MARK_TEXT: Record<ForkMark, string> = {
  needs_you: 'Needs you',
  working: 'Working',
  new: 'Finished',
  idle: 'Idle',
  kept: 'Kept',
  discarded: 'Discarded',
};

function markColor(m: ForkMark): string {
  if (m === 'needs_you') return v('warn');
  if (m === 'working') return v('ok');
  if (m === 'new') return v('accent');
  return v('line');
}

/** A branch mark for the narrow header, where the pill shows only its count. */
function ForkGlyph(): React.ReactElement {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    >
      <circle cx="6" cy="5" r="2.2" />
      <circle cx="18" cy="5" r="2.2" />
      <circle cx="12" cy="19" r="2.2" />
      <path d="M6 7.2v2.3a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V7.2M12 12.5v4.3" />
    </svg>
  );
}

/** Open or compare this fork, or (`'root'`) the family's root. */
export type FamilyTarget = ForkRecord | 'root';

interface PillData {
  forks: ForkRecord[];
  root: FamilySide | null;
  live: LiveStatus[];
  unseenDone: Set<string>;
  omitted: number;
}

const compact = {
  height: 32,
  borderRadius: 16,
  padding: '0 12px',
  fontSize: 13,
  flexShrink: 0,
} as const;
/** The same button on a phone. */
const finger = { ...compact, height: 44, borderRadius: 22 } as const;

function Row({
  id,
  title,
  detail,
  mark,
  onOpen,
  onCompare,
  compareLabel,
  touch,
}: {
  id: string;
  title: string;
  detail: string;
  mark: ForkMark;
  onOpen: () => void;
  onCompare: () => void;
  compareLabel: string;
  touch: boolean;
}): React.ReactElement {
  const small = touch ? finger : compact;
  return (
    <div
      data-id={`fork-row-${id}`}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '8px 10px 8px 12px',
        borderRadius: 12,
        background: v('raised'),
      }}
    >
      <span
        role="img"
        aria-label={MARK_TEXT[mark]}
        title={MARK_TEXT[mark]}
        data-id={`fork-status-${id}`}
        data-mark={mark}
        style={{
          width: 8,
          height: 8,
          borderRadius: 4,
          background: markColor(mark),
          flexShrink: 0,
        }}
      />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          data-id={`fork-title-${id}`}
          style={{
            fontSize: 14,
            fontWeight: 500,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {title}
        </div>
        <div style={{ fontSize: 12, color: v('muted') }}>{detail}</div>
      </div>
      <Button
        data-id={`fork-compare-${id}`}
        aria-label={compareLabel}
        variant="ghost"
        style={{ ...small, color: v('accent') }}
        onClick={onCompare}
      >
        Compare
      </Button>
      <Button
        data-id={`fork-open-${id}`}
        aria-label={`Open ${title}`}
        variant="ghost"
        style={{
          ...small,
          border: `1px solid ${v('line')}`,
          background: v('surface'),
          color: v('text'),
        }}
        onClick={onOpen}
      >
        Open
      </Button>
    </div>
  );
}

function ForksList({
  source,
  onOpen,
  onCompare,
  onClose,
  touch,
}: {
  source: ValueStore<PillData>;
  touch: boolean;
  onOpen: (t: FamilyTarget) => void;
  onCompare: (t: FamilyTarget) => void;
  onClose: () => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  const { forks, root, live, unseenDone, omitted } = React.useSyncExternalStore(
    source.subscribe,
    source.get,
  );
  const byId = new Map(live.map((l) => [l.sessionId, l]));
  const go = (fn: () => void) => (): void => {
    onClose();
    fn();
  };
  return (
    <Modal
      title={pillLabel(forks.length, root !== null) ?? 'Forks'}
      onClose={onClose}
      width={440}
      data-id="forks-list"
    >
      <div
        style={{
          ...themeVars(mode),
          fontFamily: SANS,
          color: v('text'),
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        {root !== null && (
          <Row
            id="root"
            touch={touch}
            title="Original"
            detail={`${MARK_TEXT[liveMark(byId.get(root.sessionId), false)]} · where this fork started`}
            mark={liveMark(byId.get(root.sessionId), false)}
            compareLabel="Compare the original with this fork"
            onOpen={go(() => {
              onOpen('root');
            })}
            onCompare={go(() => {
              onCompare('root');
            })}
          />
        )}
        {forks.map((f) => {
          const m = forkMark(f, byId.get(f.forkId), unseenDone.has(f.forkId));
          return (
            <Row
              key={f.forkId}
              id={f.forkId}
              touch={touch}
              title={f.title}
              detail={`${MARK_TEXT[m]} · from turn ${f.sourceTurn}`}
              mark={m}
              compareLabel={`Compare ${f.title} with the session it came from`}
              onOpen={go(() => {
                onOpen(f);
              })}
              onCompare={go(() => {
                onCompare(f);
              })}
            />
          );
        })}
        {omitted > 0 && (
          <div
            data-id="forks-omitted"
            style={{ fontSize: 12.5, color: v('muted'), padding: '4px 2px' }}
          >
            {`${omitted} older not listed here`}
          </div>
        )}
      </div>
    </Modal>
  );
}

export function ForksPill({
  forks,
  root = null,
  live,
  unseenDone,
  onOpen,
  onCompare,
  omitted = 0,
  touch = false,
}: {
  forks: ForkRecord[];
  /** The family's root, when the open session is a fork. */
  root?: FamilySide | null;
  live: LiveStatus[];
  unseenDone: Set<string>;
  onOpen: (t: FamilyTarget) => void;
  onCompare: (t: FamilyTarget) => void;
  /** Older forks that are not listed. */
  omitted?: number;
  /** Phone: finger-sized buttons. */
  touch?: boolean;
}): React.ReactElement | null {
  const router = useRouter();
  const [store] = React.useState(() =>
    createValueStore<PillData>({ forks, root, live, unseenDone, omitted }),
  );
  React.useEffect(() => {
    store.set({ forks, root, live, unseenDone, omitted });
  }, [store, forks, root, live, unseenDone, omitted]);
  const label = pillLabel(forks.length, root !== null);
  if (label === null) return null;
  const dot = unseenDone.size > 0;
  return (
    <Pressable
      data-id="forks-pill"
      aria-label={
        dot ? `${label}, new results: show them` : `${label}: show them`
      }
      onPress={() => {
        const pop = router.openPopup(
          <ForksList
            source={store}
            touch={touch}
            onOpen={onOpen}
            onCompare={onCompare}
            onClose={() => {
              pop.hide();
            }}
          />,
          { mode: 'transient' },
        );
      }}
      style={{
        height: touch ? 44 : 36,
        padding: '0 14px',
        borderRadius: touch ? 22 : 18,
        border: `1px solid ${v('line')}`,
        background: v('surface'),
        color: v('text'),
        fontSize: 12.5,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        whiteSpace: 'nowrap',
        flexShrink: 0,
      }}
    >
      {dot && (
        <span
          data-id="forks-pill-dot"
          aria-hidden="true"
          style={{
            width: 7,
            height: 7,
            borderRadius: 4,
            background: v('accent'),
          }}
        />
      )}
      {forks.length > 0 ? (
        <>
          <span className="h-narrow" aria-hidden="true">
            <ForkGlyph />
          </span>
          {forks.length}
          <span className="h-wide">
            {label.slice(String(forks.length).length)}
          </span>
        </>
      ) : (
        label
      )}
    </Pressable>
  );
}
