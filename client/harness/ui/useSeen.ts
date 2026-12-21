// When each session was last looked at (~/.ugly-code/seen.json via the
// harness-index task). One page-wide store, so the side panel, Home and the open
// session agree; marks are applied optimistically.
import React from 'react';
import {
  listSeenFromTask,
  markManySeenViaTask,
  markSeenViaTask,
} from '../index/indexClient';
import type { SeenState } from './sessionMarks';

let state: SeenState | null = null;
const listeners = new Set<() => void>();

function set(next: SeenState): void {
  state = next;
  for (const l of listeners) l();
}

/** Merge a reply from the task with marks made since it was sent (latest time wins). */
function merge(reply: SeenState): SeenState {
  if (state === null) return reply;
  const seen: Record<string, number> = { ...reply.seen };
  for (const [id, at] of Object.entries(state.seen))
    seen[id] = Math.max(seen[id] ?? -Infinity, at);
  return { since: reply.since, seen };
}

/** Load (or reload) the stored state. */
export function reloadSeen(): void {
  listSeenFromTask().then(
    (s) => {
      set(merge(s));
    },
    (e: unknown) => {
      console.warn('harness: loading seen sessions failed', e);
    },
  );
}

export async function markSessionsSeen(
  marks: { sessionId: string; at: number }[],
): Promise<void> {
  set(merge(await markManySeenViaTask(marks)));
}

export function markSessionSeen(
  sessionId: string,
  at: number = Date.now(),
): void {
  if (state !== null)
    set({
      since: state.since,
      seen: {
        ...state.seen,
        [sessionId]: Math.max(state.seen[sessionId] ?? -Infinity, at),
      },
    });
  markSeenViaTask(sessionId, at).then(
    (s) => {
      set(merge(s));
    },
    (e: unknown) => {
      console.warn('harness: saving a seen session failed', e);
    },
  );
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** The seen state; null until it loads. Reloaded when a component using it mounts. */
export function useSeen(): SeenState | null {
  React.useEffect(() => {
    reloadSeen();
  }, []);
  return React.useSyncExternalStore(subscribe, () => state);
}

function looking(): boolean {
  return document.visibilityState === 'visible' && document.hasFocus();
}

/**
 * Marks the session seen while its page is visible and the window focused: on
 * open, on regaining focus, and again whenever `bump` changes (a turn ended).
 */
export function useMarkSeenWhileLooking(sessionId: string, bump: string): void {
  React.useEffect(() => {
    if (looking()) markSessionSeen(sessionId);
  }, [sessionId, bump]);
  React.useEffect(() => {
    const on = (): void => {
      if (looking()) markSessionSeen(sessionId);
    };
    window.addEventListener('focus', on);
    document.addEventListener('visibilitychange', on);
    return () => {
      window.removeEventListener('focus', on);
      document.removeEventListener('visibilitychange', on);
    };
  }, [sessionId]);
}
