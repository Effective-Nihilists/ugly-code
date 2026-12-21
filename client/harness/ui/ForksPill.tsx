// The header's "2 forks" pill: hidden without forks, an accent dot when a fork finished
// a turn you have not looked at. It opens the family's list: status dot, title, Open,
// and Compare (the fork against the session it was forked from).
import React from 'react';
import { Button, Modal, Pressable } from 'ugly-app/client';
import type { ForkRecord } from '../../../shared/harness/forks';
import { useRouter } from '../../router';
import type { LiveStatus } from './homeModel';
import { createValueStore, type ValueStore } from './RunningAgents';
import { SANS, themeVars, useHarnessMode, v } from './theme';

export function forksLabel(n: number): string {
  return `${n} ${n === 1 ? 'fork' : 'forks'}`;
}

type ForkMark = 'needs_you' | 'working' | 'new' | 'idle' | 'kept' | 'discarded';

export function forkMark(
  f: ForkRecord,
  live: LiveStatus | undefined,
  unseen: boolean,
): ForkMark {
  if (f.status === 'kept') return 'kept';
  if (f.status === 'discarded') return 'discarded';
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

interface PillData {
  forks: ForkRecord[];
  live: LiveStatus[];
  unseenDone: Set<string>;
}

function ForksList({
  source,
  onOpen,
  onCompare,
  onClose,
}: {
  source: ValueStore<PillData>;
  onOpen: (id: string) => void;
  onCompare: (a: string, b: string) => void;
  onClose: () => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  const { forks, live, unseenDone } = React.useSyncExternalStore(
    source.subscribe,
    source.get,
  );
  const byId = new Map(live.map((l) => [l.sessionId, l]));
  const small = {
    height: 32,
    borderRadius: 16,
    padding: '0 12px',
    fontSize: 13,
    flexShrink: 0,
  } as const;
  return (
    <Modal
      title={forksLabel(forks.length)}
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
        {forks.map((f) => {
          const m = forkMark(f, byId.get(f.forkId), unseenDone.has(f.forkId));
          return (
            <div
              key={f.forkId}
              data-id={`fork-row-${f.forkId}`}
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
                aria-label={MARK_TEXT[m]}
                title={MARK_TEXT[m]}
                data-id={`fork-status-${f.forkId}`}
                data-mark={m}
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  background: markColor(m),
                  flexShrink: 0,
                }}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  data-id={`fork-title-${f.forkId}`}
                  style={{
                    fontSize: 14,
                    fontWeight: 500,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {f.title}
                </div>
                <div style={{ fontSize: 12, color: v('muted') }}>
                  {MARK_TEXT[m]} · from turn {f.sourceTurn}
                </div>
              </div>
              <Button
                data-id={`fork-compare-${f.forkId}`}
                aria-label={`Compare ${f.title} with the session it came from`}
                variant="ghost"
                style={{ ...small, color: v('accent') }}
                onClick={() => {
                  onClose();
                  onCompare(f.sourceSessionId, f.forkId);
                }}
              >
                Compare
              </Button>
              <Button
                data-id={`fork-open-${f.forkId}`}
                aria-label={`Open ${f.title}`}
                variant="ghost"
                style={{
                  ...small,
                  border: `1px solid ${v('line')}`,
                  background: v('surface'),
                  color: v('text'),
                }}
                onClick={() => {
                  onClose();
                  onOpen(f.forkId);
                }}
              >
                Open
              </Button>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

export function ForksPill({
  forks,
  live,
  unseenDone,
  onOpen,
  onCompare,
}: {
  forks: ForkRecord[];
  live: LiveStatus[];
  unseenDone: Set<string>;
  onOpen: (id: string) => void;
  onCompare: (a: string, b: string) => void;
}): React.ReactElement | null {
  const router = useRouter();
  const [store] = React.useState(() =>
    createValueStore<PillData>({ forks, live, unseenDone }),
  );
  React.useEffect(() => {
    store.set({ forks, live, unseenDone });
  }, [store, forks, live, unseenDone]);
  if (forks.length === 0) return null;
  const dot = unseenDone.size > 0;
  const label = forksLabel(forks.length);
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
        height: 36,
        padding: '0 14px',
        borderRadius: 18,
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
      {label}
    </Pressable>
  );
}
