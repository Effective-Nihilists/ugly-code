// Every local session with the live status of our own proxies, polled. Shared by
// Home, the session page's header and its side panel: one poll feeds them all.
import React from 'react';
import type { SessionRow } from '../../../shared/harness/types';
import { listSessionRowsFromTask } from '../index/indexClient';
import { reloadSeen } from './useSeen';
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

interface State {
  rows: SessionRow[] | null;
  live: LiveStatus[];
  error: string | null;
}

// The last list fetched outlives the page, so one mounted by a session switch
// shows it at once instead of a loading state (it is refreshed right after).
let state: State = { rows: null, live: [], error: null };
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let started = 0;
let applied = 0;
let inFlight = 0;
let reloadRequired = false;
function stopPolling() {
  if (timer !== null) clearInterval(timer);
  timer = null;
  document.removeEventListener('visibilitychange', pollVisibleList);
  window.removeEventListener('task-upgrade-required', onReloadRequired);
}
function onReloadRequired() {
  reloadRequired = true;
  stopPolling();
}

function apply(seq: number, next: State): void {
  if (seq < applied) return; // a newer list already arrived
  applied = seq;
  state = next;
  for (const l of listeners) l();
}

async function refresh(): Promise<void> {
  const seq = ++started;
  inFlight++;
  try {
    // The model overlays live state itself. Start the disk scan immediately
    // and show saved sessions even if a proxy hasn't responded yet.
    const scan = listSessionRowsFromTask([]);
    // A slow Studio task enumeration must not discard a successful disk scan.
    // Keep the last live overlay until the next poll can replace it.
    const statuses = liveProxyStatuses().catch((error: unknown) => {
      if (!(error instanceof Error && error.message.includes('timed out')))
        throw error;
      return state.live;
    });
    if (state.rows === null)
      void scan.then(
        (rows) => {
          if (seq > applied)
            apply(seq, { rows, live: state.live, error: null });
        },
        () => undefined,
      );
    const [rows, live] = await Promise.all([scan, statuses]);
    apply(seq, { rows, live, error: null });
  } catch (e) {
    apply(seq, {
      ...state,
      error: e instanceof Error ? e.message : String(e),
    });
  } finally {
    inFlight--;
  }
}

function pollVisibleList(): void {
  if (document.hidden) return;
  if (!inFlight) void refresh();
  // A linked phone can mark a completion read on the same computer.
  reloadSeen();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  // All subscribers share the snapshot. Mounting another title or panel
  // should not rescan every session on the host.
  if (!reloadRequired && timer === null) {
    window.addEventListener('task-upgrade-required', onReloadRequired);
    if (!inFlight) void refresh();
    timer = setInterval(pollVisibleList, POLL_MS);
    document.addEventListener('visibilitychange', pollVisibleList);
  }
  return () => {
    listeners.delete(cb);
    if (listeners.size > 0 || timer === null) return;
    stopPolling();
  };
}

const read = (): State => state;

export function useSessionList(): SessionList {
  const s = React.useSyncExternalStore(subscribe, read, read);
  const model = React.useMemo(
    () => buildHomeModel(s.rows ?? [], s.live),
    [s.rows, s.live],
  );
  return { rawRows: s.rows, live: s.live, model, error: s.error, refresh };
}

export function useListedStatus(
  sessionId: string,
  harness: SessionRow['harness'],
): LiveStatus | undefined {
  const s = React.useSyncExternalStore(subscribe, read, read);
  return s.live.find((x) => x.sessionId === sessionId && x.harness === harness);
}

/** The session's name as every list shows it; undefined until it is listed. */
export function useListedTitle(sessionId: string): string | undefined {
  const s = React.useSyncExternalStore(subscribe, read, read);
  return s.rows?.find((r) => r.sessionId === sessionId)?.title;
}

/** Read the list again now (after a rename), wherever it is shown. */
export function refreshSessionList(): Promise<void> {
  return refresh();
}

/** Capture the current list on either side of an asynchronous deletion. */
export function sessionRowsSnapshot(): SessionRow[] {
  return buildHomeModel(state.rows ?? [], state.live).rows;
}
