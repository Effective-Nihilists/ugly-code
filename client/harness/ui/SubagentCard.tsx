// A sub-agent in its parent's chat: status, what it was asked, type and model,
// elapsed time, tool calls and its latest activity. Opens its read-only history.
import React from 'react';
import { Pressable } from 'ugly-app/client';
import type {
  SubagentItem,
  SubagentStatus,
} from '../../../shared/harness/types';
import {
  elapsedMs,
  formatElapsed,
  statusLabel,
  subagentKindLine,
} from './subagentModel';
import { MONO, v, type ColorToken } from './theme';
import { useNow } from './useNow';

// Amber is reserved for "needs you"; sub-agents never use it.
const TONE: Record<SubagentStatus, { fg: ColorToken; bg: ColorToken }> = {
  running: { fg: 'accent', bg: 'accentSoft' },
  done: { fg: 'ok', bg: 'raised' },
  failed: { fg: 'del', bg: 'raised' },
  stopped: { fg: 'muted', bg: 'raised' },
};

// The running dot's pulse, added to the document once (not once per card).
const PULSE_ID = 'h-pulse-keyframes';
export function usePulseKeyframes(): void {
  React.useEffect(() => {
    if (document.getElementById(PULSE_ID) !== null) return;
    const el = document.createElement('style');
    el.id = PULSE_ID;
    el.textContent =
      '@keyframes h-pulse { 0%, 100% { opacity: 1 } 50% { opacity: 0.35 } }';
    document.head.appendChild(el);
  }, []);
}

export function SubagentStatusPill({
  status,
}: {
  status: SubagentStatus;
}): React.ReactElement {
  usePulseKeyframes();
  const t = TONE[status];
  return (
    <span
      data-id="subagent-status"
      data-status={status}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        height: 22,
        padding: '0 9px',
        borderRadius: 11,
        background: v(t.bg),
        color: v(t.fg),
        fontSize: 12,
        fontWeight: 500,
        flexShrink: 0,
      }}
    >
      <span
        aria-hidden="true"
        style={{
          width: 6,
          height: 6,
          borderRadius: 3,
          background: v(t.fg),
          ...(status === 'running'
            ? { animation: 'h-pulse 1.4s ease-in-out infinite' }
            : {}),
        }}
      />
      {statusLabel(status)}
    </span>
  );
}

export function SubagentElapsed({
  card,
}: {
  card: SubagentItem;
}): React.ReactElement | null {
  const now = useNow(card.status === 'running');
  const ms = elapsedMs(card, now);
  if (ms === undefined) return null;
  return (
    <span
      data-id="subagent-elapsed"
      style={{ fontVariantNumeric: 'tabular-nums' }}
    >
      {formatElapsed(ms)}
    </span>
  );
}

export function SubagentCard({
  item,
  onOpen,
  via,
}: {
  item: SubagentItem;
  onOpen: (id: string) => void;
  /** The SendMessage that messaged this agent, when the card is shown there. */
  via?: string;
}): React.ReactElement {
  const tools = `${item.toolUses} tool ${item.toolUses === 1 ? 'call' : 'calls'}`;
  return (
    <Pressable
      data-id={
        via !== undefined ? `subagent-via-${via}` : `subagent-${item.id}`
      }
      aria-label={`Sub-agent: ${item.description}, ${statusLabel(item.status)}. Open its messages`}
      onPress={() => {
        onOpen(item.id);
      }}
      style={{
        display: 'block',
        width: '100%',
        boxSizing: 'border-box',
        textAlign: 'left',
        padding: '12px 16px',
        borderRadius: 16,
        border: `1px solid ${v('line')}`,
        background: v('surface'),
        color: v('text'),
        cursor: 'pointer',
      }}
    >
      <div
        style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}
      >
        <SubagentStatusPill status={item.status} />
        <span
          data-id="subagent-description"
          style={{
            fontWeight: 600,
            fontSize: 14,
            minWidth: 0,
            flex: 1,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {item.description}
        </span>
        <span style={{ color: v('muted'), fontSize: 12.5, flexShrink: 0 }}>
          <SubagentElapsed card={item} />
        </span>
      </div>
      <div
        data-id="subagent-meta"
        style={{
          marginTop: 6,
          color: v('muted'),
          fontSize: 12.5,
          display: 'flex',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <span>{subagentKindLine(item)}</span>
        <span aria-hidden="true">·</span>
        <span data-id="subagent-tools">{tools}</span>
      </div>
      {item.activity !== undefined && item.activity !== '' && (
        <div
          data-id="subagent-activity"
          style={{
            marginTop: 6,
            color: v('muted'),
            fontFamily: MONO,
            fontSize: 12,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {item.activity}
        </div>
      )}
    </Pressable>
  );
}
