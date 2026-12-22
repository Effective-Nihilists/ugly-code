import { ActivitySpinner } from '../../ActivitySpinner';
// Shared pieces of the phone pages: a full-height touch-first shell, and the status pill (amber only for "Needs you").
import React from 'react';
import { useSafeAreaInsets } from 'ugly-app/client';
import { MONO, SANS, themeVars, useHarnessMode, v } from '../ui/theme';
import type { RemoteSessionRow } from '../../../shared/harness/remote';

// Lists run under the home indicator and the session header; these say how much
// padding keeps their first and last rows clear of both. The shared views read them
// with a 0px fallback, so the desktop is unchanged.
//   --h-pad-top     set by a page whose header floats over its list
//   --h-pad-bottom  the bottom safe area
const SHELL_CSS = `
[data-phone-shell] { --h-composer-gap: 10px; }
/* Let messages scroll all the way to the input. Keep the breathing room after the final message. */
[data-id="remote-session"] { --h-chat-end-gap: 10px; --h-composer-top: 0px; }
[data-phone-shell] .cm-content { padding-bottom: calc(4px + var(--h-pad-bottom, 0px)); }
`;

export type PhoneVars = React.CSSProperties & {
  '--h-pad-top'?: string;
  '--h-pad-bottom'?: string;
};

/**
 * Pads the sides only: the page's header clears the status bar (`8px +
 * --safe-area-inset-top`) and its list the bottom, so both can scroll to the edges.
 * `inset`: a page that does not scroll to the edges; the shell clears top and bottom.
 */
export function PhoneShell({
  id,
  inset = false,
  children,
}: {
  id: string;
  inset?: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  const mode = useHarnessMode();
  const { bottom } = useSafeAreaInsets();
  const pads: PhoneVars = {
    '--h-pad-bottom': inset
      ? '0px'
      : `max(${bottom}px, var(--safe-area-inset-bottom, 0px))`,
  };
  return (
    <div
      data-id={id}
      data-harness-root=""
      data-phone-shell=""
      style={{
        ...themeVars(mode),
        ...pads,
        height: '100%',
        background: v('bg'),
        color: v('text'),
        fontFamily: SANS,
        boxSizing: 'border-box',
        paddingLeft: 'var(--safe-area-inset-left)',
        paddingRight: 'var(--safe-area-inset-right)',
        ...(inset
          ? {
              paddingTop: 'var(--safe-area-inset-top)',
              paddingBottom: 'var(--safe-area-inset-bottom)',
            }
          : {}),
        display: 'flex',
        flexDirection: 'column',
        WebkitTextSizeAdjust: '100%',
      }}
    >
      <style>{SHELL_CSS}</style>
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
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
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
      {status === 'working' && <ActivitySpinner size={12} />}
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
