// The forks of the open session's family (ruling 9: the root plus every fork made
// from it or its forks), their live statuses, and which finished a turn unseen.
// Refreshed on focus, and every 10 s while the page is visible and the family has
// any fork (a session with none only checks on focus).
import React from 'react';
import type { ForkRecord } from '../../../shared/harness/forks';
import { mainFolderOf } from './compareModel';
import { desktopForksApi, type ForksApi, type SideRef } from './forksApi';
import type { LiveStatus } from './homeModel';
import type { SeenState } from './sessionMarks';
import { useSeen } from './useSeen';

const REFRESH_MS = 10_000;
/** focus and visibilitychange fire together when you come back: one refresh. */
const FOCUS_DEDUPE_MS = 1_000;

/** One side of a comparison, or a session to open. */
export type FamilySide = SideRef;

/** Where a fork's conversation lives: its worktree while active; after Keep the main folder. */
export function memberCwd(r: ForkRecord): string {
  return r.status === 'active' ? r.cwd : mainFolderOf(r);
}

export interface Family {
  /** Every fork of the family but the open session, oldest first. */
  forks: ForkRecord[];
  /** The family's root, when the open session is itself a fork. */
  root: FamilySide | null;
}

/** This session's family: found through its own record (a fork) or by its id (a root). */
export function familyOf(all: ForkRecord[], sessionId: string): Family {
  const own = all.find((r) => r.forkId === sessionId);
  const rootId = own?.rootSessionId ?? sessionId;
  const members = all.filter((r) => r.rootSessionId === rootId);
  const forks = members
    .filter((r) => r.forkId !== sessionId)
    .sort((a, b) => a.createdAt - b.createdAt);
  if (own === undefined) return { forks, root: null };
  // The root is no record: a fork made straight from it knows its folder.
  const direct = members.find((r) => r.sourceSessionId === rootId);
  return {
    forks,
    root: { sessionId: rootId, cwd: direct?.sourceCwd ?? own.repoRoot },
  };
}

/** The session a fork was made from, located like any member (or the open session itself). */
export function sourceSide(
  f: ForkRecord,
  all: ForkRecord[],
  here: FamilySide,
): FamilySide {
  if (f.sourceSessionId === here.sessionId) return here;
  const src = all.find((r) => r.forkId === f.sourceSessionId);
  return {
    sessionId: f.sourceSessionId,
    cwd: src !== undefined ? memberCwd(src) : f.sourceCwd,
  };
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

export interface ForksView extends Family {
  /** Every record seen (for locating sources). */
  all: ForkRecord[];
  live: LiveStatus[];
  /** Older forks that are not listed (a phone's reply is limited). */
  omitted: number;
  unseenDone: Set<string>;
  refresh: () => void;
  /** The list has been read once (a phone's computer may be too old to answer it). */
  loaded: boolean;
}

/** The family on this computer. */
export function useForks(sessionId: string, enabled: boolean): ForksView {
  const seen = useSeen();
  return useForksFrom(desktopForksApi, sessionId, enabled, seen);
}

/** The family through any ForksApi; `localSeen` when the caller has its own seen store. */
export function useForksFrom(
  api: ForksApi,
  sessionId: string,
  enabled: boolean,
  localSeen: SeenState | null = null,
): ForksView {
  const [all, setAll] = React.useState<ForkRecord[]>([]);
  const [live, setLive] = React.useState<LiveStatus[]>([]);
  const [listedSeen, setListedSeen] = React.useState<SeenState | null>(null);
  const [omitted, setOmitted] = React.useState(0);
  const [loaded, setLoaded] = React.useState(false);
  const seen = localSeen ?? listedSeen;
  const [tick, setTick] = React.useState(0);
  const refresh = React.useCallback(() => {
    setTick((n) => n + 1);
  }, []);

  React.useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void api
      .list(sessionId)
      .then((s) => {
        if (!alive) return;
        setAll(s.records);
        setLive(s.live);
        setOmitted(s.omitted ?? 0);
        setListedSeen(s.seen ?? null);
        setLoaded(true);
      })
      .catch((e: unknown) => {
        console.warn('harness: listing forks failed', e);
      });
    return () => {
      alive = false;
    };
  }, [api, sessionId, enabled, tick]);

  const family = React.useMemo(
    () => familyOf(all, sessionId),
    [all, sessionId],
  );
  const poll = family.forks.length > 0 || family.root !== null;

  React.useEffect(() => {
    if (!enabled) return;
    let last = 0;
    const onBack = (): void => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - last < FOCUS_DEDUPE_MS) return;
      last = now;
      refresh();
    };
    window.addEventListener('focus', onBack);
    document.addEventListener('visibilitychange', onBack);
    const timer = poll
      ? setInterval(() => {
          if (document.visibilityState === 'visible') refresh();
        }, REFRESH_MS)
      : null;
    return () => {
      window.removeEventListener('focus', onBack);
      document.removeEventListener('visibilitychange', onBack);
      if (timer !== null) clearInterval(timer);
    };
  }, [enabled, poll, refresh]);

  const unseenDone = React.useMemo(
    () => unseenDoneForks(family.forks, live, seen),
    [family.forks, live, seen],
  );
  return { ...family, all, live, omitted, unseenDone, refresh, loaded };
}
