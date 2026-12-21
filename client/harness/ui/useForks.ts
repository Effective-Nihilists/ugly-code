// The forks of the open session's family (ruling 9: the root plus every fork made
// from it or its forks), their live statuses, and which finished a turn unseen.
// Refreshed on focus and every 10 s while the page is visible.
import React from 'react';
import type { ForkRecord } from '../../../shared/harness/forks';
import { listForks } from '../index/indexClient';
import { liveProxyStatuses } from '../proxy/proxyClient';
import type { LiveStatus } from './homeModel';
import type { SeenState } from './sessionMarks';
import { useSeen } from './useSeen';

const REFRESH_MS = 10_000;

/** This session's family, without the session itself. */
export function familyForks(
  all: ForkRecord[],
  sessionId: string,
): ForkRecord[] {
  const own = all.find((r) => r.forkId === sessionId);
  const root = own?.rootSessionId ?? sessionId;
  return all
    .filter((r) => r.rootSessionId === root && r.forkId !== sessionId)
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** Forks whose live proxy finished a turn after you last looked at them (and is not busy). */
export function unseenDoneForks(
  forks: ForkRecord[],
  live: LiveStatus[],
  seen: SeenState | null,
): Set<string> {
  const out = new Set<string>();
  if (seen === null) return out;
  const byId = new Map(live.map((l) => [l.sessionId, l]));
  for (const f of forks) {
    const l = byId.get(f.forkId);
    if (l?.lastTurnEndedAt === undefined) continue;
    if (l.state === 'running' || l.state === 'needs_you' || l.pending > 0)
      continue;
    const lastSeen = Math.max(seen.since, seen.seen[f.forkId] ?? -Infinity);
    if (l.lastTurnEndedAt > lastSeen) out.add(f.forkId);
  }
  return out;
}

export interface ForksView {
  forks: ForkRecord[];
  live: LiveStatus[];
  unseenDone: Set<string>;
  refresh: () => void;
}

export function useForks(sessionId: string, enabled: boolean): ForksView {
  const [forks, setForks] = React.useState<ForkRecord[]>([]);
  const [live, setLive] = React.useState<LiveStatus[]>([]);
  const seen = useSeen();
  const [tick, setTick] = React.useState(0);
  const refresh = React.useCallback(() => {
    setTick((n) => n + 1);
  }, []);

  React.useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void Promise.all([listForks(), liveProxyStatuses()])
      .then(([all, l]) => {
        if (!alive) return;
        setForks(familyForks(all, sessionId));
        setLive(l);
      })
      .catch((e: unknown) => {
        console.warn('harness: listing forks failed', e);
      });
    return () => {
      alive = false;
    };
  }, [sessionId, enabled, tick]);

  React.useEffect(() => {
    if (!enabled) return;
    const onFocus = (): void => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, REFRESH_MS);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
      clearInterval(timer);
    };
  }, [enabled, refresh]);

  const unseenDone = React.useMemo(
    () => unseenDoneForks(forks, live, seen),
    [forks, live, seen],
  );
  return { forks, live, unseenDone, refresh };
}
