import React from 'react';
import type { ProxySnapshot } from '../../../shared/harness/types';
import { ActivitySpinner } from '../../ActivitySpinner';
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

  if (!working) return null;
  return (
    <span
      role="status"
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
      <span>{snap.streamingText ? 'Writing…' : 'Working…'}</span>
    </span>
  );
}
