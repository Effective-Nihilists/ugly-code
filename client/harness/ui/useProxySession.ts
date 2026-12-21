// React shell over createSessionController: one controller per (sessionId, cwd,
// resume, harness), disposed on unmount and whenever any of them changes, unless it
// was handed off (handOff below) to the page that shows the same session by its real id.
import React from 'react';
import { useListedStatus } from './useSessionList';
import { useOutgoing, type Outgoing } from './useOutgoing';
import { findOrInstallClaudeCli } from '../../studio/agent/claudeCliInstall';
import { findOrInstallCodexCli } from '../../studio/agent/codexCliDetect';
import { PROD_ORIGIN } from '../../../shared/harness/remote';
import type { HarnessKind } from '../../../shared/harness/types';
import { openProxy } from '../proxy/proxyClient';
import {
  createSessionController,
  type SessionController,
  type SessionDeps,
  type SessionView,
} from './sessionController';

export {
  appendComposer,
  prefillComposer,
  stashDraft,
  stashSend,
  takeDraft,
  takeSend,
} from './sessionController';
export type { SessionView } from './sessionController';

const realDeps: SessionDeps = {
  // Like the index task: production builds use production, a dev build its own server.
  openProxy: (o) =>
    openProxy({
      ...o,
      origin: import.meta.env.DEV ? window.location.origin : PROD_ORIGIN,
    }),
  cliPath: (harness, cwd, onInstalling) =>
    harness === 'codex'
      ? findOrInstallCodexCli(onInstalling)
      : findOrInstallClaudeCli(cwd, onInstalling),
};

/** A handed-off controller is disposed if no page takes it within this time. */
const HANDOFF_MS = 30_000;

/**
 * Controllers waiting for the page of their session's real id. A new Codex session
 * opens under a page-chosen id and learns its thread id from the snapshot; the page
 * then replaces its URL with the thread id, which mounts a new page, and that page
 * takes this controller instead of opening the proxy again. Page-local state only.
 */
const handoffs = new Map<string, SessionController>();

function handoffKey(harness: HarnessKind, sessionId: string, cwd: string) {
  return `${harness}\u0000${sessionId}\u0000${cwd}`;
}

/** A controller is waiting for this session (the page can skip resolving it). */
export function hasHandoff(
  harness: HarnessKind,
  sessionId: string,
  cwd: string,
): boolean {
  return handoffs.has(handoffKey(harness, sessionId, cwd));
}

export interface ProxySessionView extends SessionView {
  outgoing: Outgoing[];
  /** Keep this live session for the page that opens it as `sessionId` (same cwd and
   *  harness); call right before navigating there. */
  handOff: (sessionId: string) => void;
}

export function useProxySession(
  sessionId: string,
  cwd: string,
  resume = true,
  harness: HarnessKind = 'claude',
): ProxySessionView {
  const [view, setView] = React.useState<SessionView>({
    snap: null,
    handle: null,
  });
  const ctl = React.useRef<{ c: SessionController; handed: boolean } | null>(
    null,
  );
  React.useEffect(() => {
    const key = handoffKey(harness, sessionId, cwd);
    let c = handoffs.get(key);
    if (c !== undefined) {
      handoffs.delete(key);
      setView(c.adopt(setView));
    } else {
      setView({ snap: null, handle: null });
      c = createSessionController(
        { sessionId, cwd, resume, harness },
        realDeps,
        setView,
      );
      c.start();
    }
    const mine = { c, handed: false };
    ctl.current = mine;
    return () => {
      if (!mine.handed) mine.c.dispose();
      if (ctl.current === mine) ctl.current = null;
    };
  }, [sessionId, cwd, resume, harness]);
  const status = useListedStatus(sessionId, harness);
  React.useEffect(() => {
    if (status) ctl.current?.c.check(status);
  }, [status]);
  const handOff = React.useCallback(
    (to: string): void => {
      const mine = ctl.current;
      if (mine === null || mine.handed) return;
      mine.handed = true;
      const key = handoffKey(harness, to, cwd);
      handoffs.set(key, mine.c);
      setTimeout(() => {
        if (handoffs.get(key) !== mine.c) return;
        handoffs.delete(key);
        mine.c.dispose();
      }, HANDOFF_MS);
    },
    [harness, cwd],
  );
  const refresh = React.useCallback(() => {
    ctl.current?.c.refresh();
  }, []);
  const tracked = useOutgoing(view, refresh);
  return { ...tracked, handOff };
}
