// Shared pieces of the phone pages: a full-height touch-first shell with the
// safe-area insets, and the status pill (amber only for "Needs you").
import React from 'react';
import { MONO, SANS, themeVars, useHarnessMode, v } from '../ui/theme';
import type { RemoteSessionRow } from '../../../shared/harness/remote';

export function PhoneShell({
  id,
  children,
}: {
  id: string;
  children: React.ReactNode;
}): React.ReactElement {
  const mode = useHarnessMode();
  return (
    <div
      data-id={id}
      data-harness-root=""
      style={{
        ...themeVars(mode),
        height: '100%',
        background: v('bg'),
        color: v('text'),
        fontFamily: SANS,
        boxSizing: 'border-box',
        paddingTop: 'var(--safe-area-inset-top)',
        paddingLeft: 'var(--safe-area-inset-left)',
        paddingRight: 'var(--safe-area-inset-right)',
        paddingBottom: 'var(--safe-area-inset-bottom)',
        display: 'flex',
        flexDirection: 'column',
        WebkitTextSizeAdjust: '100%',
      }}
    >
      {children}
    </div>
  );
}

const LABEL: Record<RemoteSessionRow['status'], string> = {
  needs_you: 'Needs you',
  working: 'Working',
  idle: 'Idle',
  not_running: 'Not running',
};

export function StatusPill({
  status,
  id,
}: {
  status: RemoteSessionRow['status'];
  id?: string;
}): React.ReactElement {
  const amber = status === 'needs_you';
  return (
    <span
      data-id={id}
      style={{
        flex: 'none',
        fontSize: 12.5,
        fontWeight: 600,
        padding: '3px 10px',
        borderRadius: 999,
        background: amber
          ? v('warnSoft')
          : status === 'working'
            ? v('accentSoft')
            : v('raised'),
        color: amber
          ? v('warn')
          : status === 'working'
            ? v('accent')
            : v('muted'),
        whiteSpace: 'nowrap',
      }}
    >
      {LABEL[status]}
    </span>
  );
}

export function Note({
  id,
  children,
  tone = 'muted',
}: {
  id: string;
  children: React.ReactNode;
  tone?: 'muted' | 'del';
}): React.ReactElement {
  return (
    <div data-id={id} style={{ fontSize: 15, lineHeight: 1.5, color: v(tone) }}>
      {children}
    </div>
  );
}

export const mono: React.CSSProperties = { fontFamily: MONO };
