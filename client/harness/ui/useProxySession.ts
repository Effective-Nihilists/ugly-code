// React shell over createSessionController: one controller per (sessionId, cwd,
// resume), disposed on unmount and whenever any of them changes.
import React from 'react';
import { detectClaudeCli } from '../../studio/agent/claudeCliDetect';
import { openProxy } from '../proxy/proxyClient';
import {
  createSessionController,
  type SessionDeps,
  type SessionView,
} from './sessionController';

export { prefillComposer } from './sessionController';
export type { SessionView } from './sessionController';

const realDeps: SessionDeps = {
  openProxy,
  claudePath: (cwd) => detectClaudeCli(cwd),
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
