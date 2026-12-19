// When to push a "Claude is waiting for you" notification. Pure: the computer
// link feeds it each live session's presence (from the proxy's status) and sends
// a push for every session id it returns.
//
// Rule: questions have waited since T, and the last time any view was visible and
// focused is L. Push once when now - max(T, L) >= grace, at most once per episode
// (an episode is keyed by T and ends when nothing is pending) and at most once per
// cooldown per session.

export interface LivePresence {
  sessionId: string;
  pending: number;
  needsYouSince?: number;
  lastLookedAt?: number;
  lookingNow?: boolean;
}

export const NOTIFY_GRACE_MS = 15_000;
export const NOTIFY_COOLDOWN_MS = 60_000;

export function createNotifyPolicy(
  o: { graceMs?: number; cooldownMs?: number } = {},
): {
  decide(now: number, live: LivePresence[]): string[];
} {
  const grace = o.graceMs ?? NOTIFY_GRACE_MS;
  const cooldown = o.cooldownMs ?? NOTIFY_COOLDOWN_MS;
  /** sessionId -> the episode (needsYouSince) already pushed for. */
  const notified = new Map<string, number>();
  const lastPush = new Map<string, number>();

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
  };
}
