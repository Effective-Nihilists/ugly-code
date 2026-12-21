// Everything a session changed, from the harness-index task (or, on a phone, from the
// computer). Read again when `refresh` changes (a turn ended, Code or Changes opened) and
// when the page becomes visible; the last answer stays up meanwhile.
import React from 'react';
import type { SessionWorkInfo, WorkState } from './sessionWorkModel';

export function useSessionWork(
  load: () => Promise<SessionWorkInfo>,
  refresh: string | number,
  enabled = true,
): WorkState {
  const [state, setState] = React.useState<{
    load: () => Promise<SessionWorkInfo>;
    work: WorkState;
  }>({ load, work: undefined });
  React.useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    const read = (): void => {
      load()
        .then((work) => {
          if (alive) setState({ load, work });
        })
        .catch((e: unknown) => {
          console.warn('harness: reading the session work failed', e);
          // An earlier answer is better than none.
          if (alive)
            setState((s) =>
              s.load === load && s.work != null ? s : { load, work: null },
            );
        });
    };
    read();
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') read();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load, refresh, enabled]);
  return state.load === load ? state.work : undefined;
}
