// Running sub-agents: the strip above the composer, and the full list (from the
// strip's "N more", or the header pill off the Chat tab), each opening its history.
import React from 'react';
import { Modal, Pressable } from 'ugly-app/client';
import type { SubagentItem } from '../../../shared/harness/types';
import { useRouter } from '../../router';
import { SubagentElapsed, usePulseKeyframes } from './SubagentCard';
import { subagentKindLine } from './subagentModel';
import { MONO, SANS, themeVars, useHarnessMode, v } from './theme';

/** A value the popup reads live (the popup is rendered once, outside the page's tree). */
export interface ValueStore<T> {
  get: () => T;
  set: (v: T) => void;
  subscribe: (fn: () => void) => () => void;
}

export function createValueStore<T>(initial: T): ValueStore<T> {
  let value = initial;
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set: (v) => {
      if (v === value) return;
      value = v;
      for (const fn of subs) fn();
    },
    subscribe: (fn) => {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
  };
}

export function runningAgentsLabel(n: number): string {
  return `${n} ${n === 1 ? 'agent' : 'agents'} running`;
}

export function RunningAgents({
  source,
  onOpen,
  onClose,
}: {
  source: ValueStore<SubagentItem[]>;
  onOpen: (toolUseId: string) => void;
  onClose: () => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  const agents = React.useSyncExternalStore(source.subscribe, source.get);
  return (
    <Modal
      title={runningAgentsLabel(agents.length)}
      onClose={onClose}
      width={420}
      data-id="running-agents"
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
        {agents.length === 0 && (
          <div style={{ color: v('muted'), fontSize: 14 }}>
            No sub-agents are running.
          </div>
        )}
        {agents.map((a) => (
          <Pressable
            key={a.id}
            data-id={`running-agent-${a.id}`}
            aria-label={`Open ${a.description}`}
            onPress={() => {
              onClose();
              onOpen(a.id);
            }}
            style={{
              display: 'block',
              padding: '10px 12px',
              borderRadius: 12,
              background: v('raised'),
              textAlign: 'left',
              color: v('text'),
            }}
          >
            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <span
                style={{
                  fontWeight: 600,
                  fontSize: 14,
                  flex: 1,
                  minWidth: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {a.description}
              </span>
              <span style={{ fontSize: 12.5, color: v('muted') }}>
                <SubagentElapsed card={a} />
              </span>
            </div>
            <div style={{ fontSize: 12.5, color: v('muted'), marginTop: 3 }}>
              {subagentKindLine(a)} · {a.toolUses} tool{' '}
              {a.toolUses === 1 ? 'call' : 'calls'}
            </div>
            {a.activity !== undefined && (
              <div
                style={{
                  fontSize: 12,
                  color: v('muted'),
                  marginTop: 3,
                  fontFamily: MONO,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {a.activity}
              </div>
            )}
          </Pressable>
        ))}
      </div>
    </Modal>
  );
}

const STRIP_ROWS = 3;

/**
 * Above the composer while any sub-agent runs: one row per agent (what it does,
 * its kind, how long), each opening its history. More than three: the rest
 * behind "N more", which opens the full list.
 */
export function RunningAgentsStrip({
  agents,
  onOpen,
  onShowAll,
  inset = 32,
}: {
  agents: SubagentItem[];
  onOpen: (toolUseId: string) => void;
  onShowAll: () => void;
  /** The composer's side padding, so the strip lines up with it. */
  inset?: number;
}): React.ReactElement | null {
  usePulseKeyframes();
  if (agents.length === 0) return null;
  const shown = agents.slice(-STRIP_ROWS);
  const more = agents.length - shown.length;
  return (
    <div
      data-id="running-agents-strip"
      style={{
        maxWidth: 760,
        width: '100%',
        margin: '0 auto',
        padding: `10px ${inset}px 0`,
        boxSizing: 'border-box',
      }}
    >
      <div
        role="status"
        aria-label={runningAgentsLabel(agents.length)}
        style={{
          borderRadius: 16,
          background: v('accentSoft'),
          padding: '8px 8px 6px',
          display: 'flex',
          flexDirection: 'column',
          gap: 2,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '2px 8px 4px',
            fontSize: 12.5,
            fontWeight: 600,
            color: v('accent'),
          }}
        >
          <span
            aria-hidden="true"
            style={{
              width: 7,
              height: 7,
              borderRadius: 4,
              background: v('accent'),
              animation: 'h-pulse 1.4s ease-in-out infinite',
            }}
          />
          <span data-id="running-agents-strip-label" style={{ flex: 1 }}>
            {runningAgentsLabel(agents.length)}
          </span>
          {more > 0 && (
            <Pressable
              data-id="running-agents-more"
              aria-label={`Show all ${agents.length} running agents`}
              onPress={onShowAll}
              style={{ color: v('accent'), fontSize: 12.5, fontWeight: 500 }}
            >
              {more} more
            </Pressable>
          )}
        </div>
        {shown.map((a) => (
          <Pressable
            key={a.id}
            data-id={`strip-agent-${a.id}`}
            aria-label={`Open ${a.description}`}
            onPress={() => {
              onOpen(a.id);
            }}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '7px 8px',
              borderRadius: 10,
              background: v('surface'),
              color: v('text'),
              minWidth: 0,
              textAlign: 'left',
            }}
          >
            <span
              style={{
                fontSize: 13.5,
                fontWeight: 500,
                minWidth: 0,
                flex: '0 1 auto',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {a.description}
            </span>
            <span
              style={{
                fontSize: 12,
                color: v('muted'),
                minWidth: 0,
                flex: '1 1 0',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {a.activity !== undefined && a.activity !== ''
                ? a.activity
                : subagentKindLine(a)}
            </span>
            <span style={{ fontSize: 12, color: v('muted'), flexShrink: 0 }}>
              <SubagentElapsed card={a} />
            </span>
          </Pressable>
        ))}
      </div>
    </div>
  );
}

/** Opens the full list as a popup that keeps following `agents`. */
export function useRunningAgentsPopup(
  agents: SubagentItem[],
  onOpen: (toolUseId: string) => void,
): () => void {
  const router = useRouter();
  const [store] = React.useState(() =>
    createValueStore<SubagentItem[]>(agents),
  );
  React.useEffect(() => {
    store.set(agents);
  }, [store, agents]);
  return React.useCallback(() => {
    const pop = router.openPopup(
      <RunningAgents
        source={store}
        onOpen={onOpen}
        onClose={() => {
          pop.hide();
        }}
      />,
      { mode: 'transient' },
    );
  }, [router, store, onOpen]);
}
