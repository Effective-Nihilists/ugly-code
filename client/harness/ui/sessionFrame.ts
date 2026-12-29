import type { AgentRow, SessionRow } from '../../../shared/harness/types';
// What the session page's frame shares with the page inside it: the side panel's
// state (shown on desktop widths, open unless collapsed), the favorites, and the
// tab in view (kept when switching sessions from the panel).
import React from 'react';
import type { Frame } from './SessionPage';
import type { SessionTab } from './SessionHeader';
import type { Favorites } from './useFavorites';

export interface SessionFrame {
  /** The sidebar's actual order, including search and session drafts. */
  panelRows: React.RefObject<readonly SessionRow[] | null>;
  selectSession: React.ComponentProps<typeof Frame>['select'];
  setPanelAgents: (value: { sessionId: string; rows: AgentRow[] }) => void;
  returnToParent?: (() => void) | undefined;
  /** Wide enough for the side panel. */
  desktop: boolean;
  drawerOpen: boolean;
  /** The panel is shown (desktop and not collapsed). */
  panelOpen: boolean;
  setUsage: (
    badge: {
      usage: string;
      host?: string;
      ringPct: number | undefined;
      open: (() => void) | null;
    } | null,
  ) => void;
  togglePanel: () => void;
  favorites: Favorites;
  /** The page writes its tab here; the panel reads it when switching sessions. */
  tabRef: React.RefObject<SessionTab>;
}

export const SessionFrameContext = React.createContext<SessionFrame | null>(
  null,
);

export const PANEL_STORAGE_KEY = 'ugly-code:session-panel';

export function readPanelOpen(): boolean {
  try {
    return localStorage.getItem(PANEL_STORAGE_KEY) !== 'closed';
  } catch {
    return true;
  }
}

export function writePanelOpen(open: boolean): void {
  try {
    localStorage.setItem(PANEL_STORAGE_KEY, open ? 'open' : 'closed');
  } catch {
    // Private mode or storage full: the choice lasts for this page only.
  }
}

export function useMediaQuery(q: string): boolean {
  const [hit, setHit] = React.useState(
    () => typeof window !== 'undefined' && window.matchMedia(q).matches,
  );
  React.useEffect(() => {
    const m = window.matchMedia(q);
    const on = (): void => {
      setHit(m.matches);
    };
    on();
    m.addEventListener('change', on);
    return () => {
      m.removeEventListener('change', on);
    };
  }, [q]);
  return hit;
}
