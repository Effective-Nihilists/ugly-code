// Every local session with the live status of our own proxies, polled. Shared
// by Home and the session page's side panel.
import React from 'react';
import type { SessionRow } from '../../../shared/harness/types';
import { listSessionRowsFromTask } from '../index/indexClient';
import { liveProxyStatuses } from '../proxy/proxyClient';
import { buildHomeModel, type HomeModel, type LiveStatus } from './homeModel';

export const POLL_MS = 5000;

export interface SessionList {
  /** null until the first list arrives. */
  rawRows: SessionRow[] | null;
  live: LiveStatus[];
  model: HomeModel;
  error: string | null;
  refresh: () => Promise<void>;
}

// The last list fetched, so a page mounted by a session switch shows it at once
// instead of a loading state (it is refreshed right after).
let last: { rows: SessionRow[]; live: LiveStatus[] } | null = null;

export function useSessionList(): SessionList {
  const [rawRows, setRawRows] = React.useState<SessionRow[] | null>(
    () => last?.rows ?? null,
  );
  const [live, setLive] = React.useState<LiveStatus[]>(() => last?.live ?? []);
  const [error, setError] = React.useState<string | null>(null);

  const refresh = React.useCallback(async (): Promise<void> => {
    try {
      const l = await liveProxyStatuses();
      const rows = await listSessionRowsFromTask(l.map((x) => x.sessionId));
      last = { rows, live: l };
      setLive(l);
      setRawRows(rows);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  React.useEffect(() => {
    void refresh();
    const t = setInterval(() => {
      void refresh();
    }, POLL_MS);
    return () => {
      clearInterval(t);
    };
  }, [refresh]);

  const model = React.useMemo(
    () => buildHomeModel(rawRows ?? [], live),
    [rawRows, live],
  );
  return { rawRows, live, model, error, refresh };
}
