import { ChevronDown, ChevronRight } from 'lucide-react';
import { savePreference, usePreference } from './preferences';
// Running sub-agents: the strip above the composer, and the full list (from the
// header pill off the Chat tab), each opening its history.
import { ActivitySpinner } from '../../ActivitySpinner';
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

/** Keep every agent reachable above the composer while leaving chat space. */
export function RunningAgentsStrip({
  agents,
  onOpen,
  inset = 32,
}: {
  agents: SubagentItem[];
  onOpen: (toolUseId: string) => void;
  /** The composer's side padding, so the strip lines up with it. */
  inset?: number;
}): React.ReactElement | null {
  const saved = usePreference('runningAgents');
  const [temporary, setTemporary] = React.useState<boolean>();
  const expanded = temporary ?? saved === 'Expanded';
  if (agents.length === 0) return null;
  return (
    <div
      data-id="running-agents-strip"
      style={{
        maxWidth: 760,
        width: '100%',
        margin: '0 auto',
        padding: `0 ${inset}px 10px`,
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
        <Pressable
          data-id="running-agents-toggle"
          aria-expanded={expanded}
          aria-label={
            (expanded ? 'Collapse ' : 'Expand ') +
            runningAgentsLabel(agents.length)
          }
          onPress={() => {
            try {
              savePreference(
                'runningAgents',
                expanded ? 'Collapsed' : 'Expanded',
              );
              setTemporary(undefined);
            } catch {
              setTemporary(!expanded);
            }
          }}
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
          <ActivitySpinner />
          <span data-id="running-agents-strip-label" style={{ flex: 1 }}>
            {runningAgentsLabel(agents.length)}
          </span>
          {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        </Pressable>
        {expanded && (
          <div
            data-id="running-agents-list"
            style={{
              display: 'grid',
              gap: 2,
              maxHeight: 'min(22dvh, 144px)',
              overflowY: 'auto',
              overscrollBehavior: 'contain',
            }}
          >
            {agents.map((a) => (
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
                <span
                  style={{ fontSize: 12, color: v('muted'), flexShrink: 0 }}
                >
                  <SubagentElapsed card={a} />
                </span>
              </Pressable>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
