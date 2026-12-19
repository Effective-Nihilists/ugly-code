// React shell over createSessionController: one controller per (sessionId, cwd,
// mode, resume), disposed on unmount and whenever any of them changes.
import React from 'react';
import { detectClaudeCli } from '../../studio/agent/claudeCliDetect';
import { readSessionHistory } from '../index/indexClient';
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
  readHistory: readSessionHistory,
  claudePath: (cwd) => detectClaudeCli(cwd),
  isVisible: () => document.visibilityState === 'visible',
};

export function useProxySession(
  sessionId: string,
  cwd: string,
  mode: 'live' | 'watch',
  resume = true,
): SessionView {
  const [view, setView] = React.useState<SessionView>({ snap: null, handle: null, readOnly: mode === 'watch' });
  React.useEffect(() => {
    setView({ snap: null, handle: null, readOnly: mode === 'watch' });
    const c = createSessionController({ sessionId, cwd, mode, resume }, realDeps, setView);
    c.start();
    return () => {
      c.dispose();
    };
  }, [sessionId, cwd, mode, resume]);
  return view;
}
