// Popup behind the header's "N agents running" pill: each running sub-agent, newest
// last, opening its history.
import React from 'react';
import { Modal, Pressable } from 'ugly-app/client';
import type { SubagentItem } from '../../../shared/harness/types';
import { SubagentElapsed } from './SubagentCard';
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
