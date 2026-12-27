import React from 'react';
import type { ProxySnapshot } from '../../../shared/harness/types';
import { ActivitySpinner } from '../../ActivitySpinner';
import { formatElapsed } from './subagentModel';
import { useNow } from './useNow';
import { v } from './theme';

// Keep the transcript viewport fixed. Only the scrollable end spacer
// follows the height of the composer, including draft, queue and safe area.
export function ChatDock({ children }: { children: React.ReactNode }) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const dock = ref.current!;
    const pane = dock.parentElement!;
    const measure = () => {
      pane.style.setProperty(
        '--chat-overlap',
        String(dock.offsetHeight) + 'px',
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    return () => {
      observer.disconnect();
      pane.style.removeProperty('--chat-overlap');
    };
  }, []);
  return (
    <div ref={ref} className="chat-dock">
      {children}
    </div>
  );
}

export function WorkingIndicator({ snap }: { snap: ProxySnapshot }) {
  // Agents can briefly report idle between consecutive tool rounds. Only
  // smooth the indicator. Approvals, input controls and status stay live.
  const [workingSession, setWorkingSession] = React.useState<string>();
  React.useEffect(() => {
    if (snap.state === 'running' && !snap.pending.length) {
      setWorkingSession(snap.sessionId);
      return;
    }
    const timer = window.setTimeout(() => {
      setWorkingSession(undefined);
    }, 450);
    return () => {
      window.clearTimeout(timer);
    };
  }, [snap.sessionId, snap.state, snap.pending.length]);
  const working =
    snap.pending.length === 0 &&
    (snap.state === 'running' ||
      (snap.state === 'idle' && workingSession === snap.sessionId));

  // Measure silence in this view. Queue edits and replaying the same
  // snapshot aren't agent output. A quiet tool may still be doing real work.
  const last = snap.items.at(-1);
  const tool = last?.kind === 'tool' ? last : undefined;
  const output =
    tool?.resultText ?? (last?.kind === 'assistant' ? last.text : '');
  const status = last && 'status' in last ? last.status : undefined;
  const now = useNow(working);
  const [changed, setChanged] = React.useState(Date.now);
  React.useEffect(() => {
    setChanged(Date.now());
  }, [
    working,
    snap.sessionId,
    snap.turn,
    last?.id,
    status,
    output,
    snap.streamingText,
  ]);

  if (!working) return null;
  const quiet = now - changed;
  const runningTool =
    tool?.status === 'running' && !snap.streamingText ? tool.name : undefined;
  const label = runningTool ?? (snap.streamingText ? 'Writing…' : 'Working…');
  const waiting = quiet >= 15000;
  const elapsed = formatElapsed(Math.max(0, quiet));
  const description = waiting
    ? `${runningTool ?? 'Waiting for the agent'} · No new chat output for ${elapsed}. Long commands can run without producing output.`
    : label;
  return (
    <span
      role="status"
      aria-label={waiting ? (runningTool ?? 'Waiting for agent output') : label}
      title={description}
      data-id="working-indicator"
      style={{
        display: 'inline-flex',
        gap: 6,
        alignItems: 'center',
        color: v('muted'),
        whiteSpace: 'nowrap',
      }}
    >
      <ActivitySpinner size={16} color={v('accent')} />
      <span
        aria-hidden="true"
        style={{
          fontVariantNumeric: 'tabular-nums',
          display: 'inline-flex',
          gap: 4,
        }}
      >
        <span
          style={{
            maxWidth: '11ch',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {waiting ? (runningTool ?? 'Waiting') : label}
        </span>
        {waiting && <span> {elapsed}</span>}
      </span>
    </span>
  );
}
