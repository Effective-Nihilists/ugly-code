// When to push a "Claude is waiting for you" notification. Pure: the computer
// link feeds it each live session's presence (from the proxy's status) and sends
// a push for every session id it returns.
//
// Rule: questions have waited since T, and the last time any view was visible and
// focused is L. Push once when now - max(T, L) >= grace, at most once per episode
// (an episode is keyed by T and ends when nothing is pending) and at most once per
// cooldown per session.
//
// Forks (design ruling 14): a fork whose turn ended pushes "A fork finished"
// once per turn end, by the same quiet rule (grace after max(turn end, last
// look), never while looking) and the same per-session cooldown, kept apart
// from the needs-you cooldown so neither kind can hold back the other. A look
// at or after the turn end means it was seen: no push. Turn ends from before
// this policy started are left alone, so a restarted index task does not
// push again for every fork that finished earlier.

export interface LivePresence {
  sessionId: string;
  pending: number;
  needsYouSince?: number;
  lastLookedAt?: number;
  lookingNow?: boolean;
}

/** A live session's presence plus what a fork-finished push needs. */
export type ForkPresence = LivePresence & {
  /** Set when the session is an active fork: its id in the fork records. */
  forkOf?: string;
  lastTurnEndedAt?: number;
  /** Last moment a view of the session was known to be visible. */
  lastVisibleAt?: number;
  /** When the fork was last marked seen (its page or compare). */
  seenAt?: number;
  state: string;
};

export const NOTIFY_GRACE_MS = 15_000;
export const NOTIFY_COOLDOWN_MS = 60_000;

export function createNotifyPolicy(
  o: {
    graceMs?: number;
    cooldownMs?: number;
    /** Forks that finished before this are left alone (default: the first check). */
    startedAt?: number;
  } = {},
): {
  decide(now: number, live: LivePresence[]): string[];
  /** Forks whose turn ended with nobody looking: push "A fork finished" for each. */
  decideForkDone(now: number, live: ForkPresence[]): string[];
} {
  const grace = o.graceMs ?? NOTIFY_GRACE_MS;
  const cooldown = o.cooldownMs ?? NOTIFY_COOLDOWN_MS;
  /** sessionId -> the episode (needsYouSince) already pushed for. */
  const notified = new Map<string, number>();
  const lastPush = new Map<string, number>();
  /**
   * sessionId -> the turn end (lastTurnEndedAt) already handled. Kept when a
   * session is missing from a check: one missed status must not push again.
   */
  const forkNotified = new Map<string, number>();
  const forkLastPush = new Map<string, number>();
  let forkStartedAt = o.startedAt;

  return {
    decide(now, live) {
      const out: string[] = [];
      const seen = new Set<string>();
      for (const s of live) {
        seen.add(s.sessionId);
        const since = s.needsYouSince;
        if (s.pending === 0 || since === undefined) {
          notified.delete(s.sessionId);
          continue;
        }
        if (s.lookingNow === true) continue;
        if (notified.get(s.sessionId) === since) continue;
        const quietSince = Math.max(since, s.lastLookedAt ?? 0);
        if (now - quietSince < grace) continue;
        const last = lastPush.get(s.sessionId);
        if (last !== undefined && now - last < cooldown) continue;
        notified.set(s.sessionId, since);
        lastPush.set(s.sessionId, now);
        out.push(s.sessionId);
      }
      // Sessions whose proxy is gone start fresh next time.
      for (const id of notified.keys()) if (!seen.has(id)) notified.delete(id);
      return out;
    },
    decideForkDone(now, live) {
      forkStartedAt ??= now;
      const out: string[] = [];
      for (const s of live) {
        const ended = s.lastTurnEndedAt;
        if (s.forkOf === undefined || ended === undefined) continue;
        // Only a finished fork: not running again, not waiting on a question.
        if (s.state !== 'idle' || s.pending > 0) continue;
        if (s.lookingNow === true) continue;
        if (forkNotified.get(s.sessionId) === ended) continue;
        const lookedAt = Math.max(
          s.lastLookedAt ?? 0,
          s.lastVisibleAt ?? 0,
          s.seenAt ?? 0,
        );
        if (ended < forkStartedAt || lookedAt >= ended) {
          forkNotified.set(s.sessionId, ended);
          continue;
        }
        if (now - ended < grace) continue;
        const last = forkLastPush.get(s.sessionId);
        if (last !== undefined && now - last < cooldown) continue;
        forkNotified.set(s.sessionId, ended);
        forkLastPush.set(s.sessionId, now);
        out.push(s.sessionId);
      }
      return out;
    },
  };
}
