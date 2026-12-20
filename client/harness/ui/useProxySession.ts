// React shell over createSessionController: one controller per (sessionId, cwd,
// resume), disposed on unmount and whenever any of them changes.
import React from 'react';
import { findOrInstallClaudeCli } from '../../studio/agent/claudeCliInstall';
import { PROD_ORIGIN } from '../../../shared/harness/remote';
import { openProxy } from '../proxy/proxyClient';
import {
  createSessionController,
  type SessionDeps,
  type SessionView,
} from './sessionController';

export {
  appendComposer,
  prefillComposer,
  stashDraft,
  takeDraft,
} from './sessionController';
export type { SessionView } from './sessionController';

const realDeps: SessionDeps = {
  // Like the index task: production builds use production, a dev build its own server.
  openProxy: (o) =>
    openProxy({
      ...o,
      origin: import.meta.env.DEV ? window.location.origin : PROD_ORIGIN,
    }),
  claudePath: (cwd, onInstalling) => findOrInstallClaudeCli(cwd, onInstalling),
};

export function useProxySession(
  sessionId: string,
  cwd: string,
  resume = true,
): SessionView {
  const [view, setView] = React.useState<SessionView>({
    snap: null,
    handle: null,
  });
  React.useEffect(() => {
    setView({ snap: null, handle: null });
    const c = createSessionController(
      { sessionId, cwd, resume },
      realDeps,
      setView,
    );
    c.start();
    return () => {
      c.dispose();
    };
  }, [sessionId, cwd, resume]);
  return view;
}
