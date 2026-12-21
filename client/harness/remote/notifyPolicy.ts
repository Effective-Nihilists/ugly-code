// Notify once per unanswered question episode or unseen completed turn.
// Completion and question cooldowns are independent. A view after completion
// counts as seen, and a restarted link ignores turns from before startup.

export interface LivePresence {
  sessionId: string;
  pending: number;
  needsYouSince?: number;
  lastLookedAt?: number;
  lookingNow?: boolean;
}

/** Presence and turn completion for both regular sessions and forks. */
export type TurnPresence = LivePresence & {
  /** Codex may use a different id for the thread and the live task. */
  threadId?: string;
  lastTurnEndedAt?: number;
  /** Last moment a view of the session was known to be visible. */
  lastVisibleAt?: number;
  /** When the session was last marked seen (its page or compare). */
  seenAt?: number;
  state: string;
};

export const NOTIFY_GRACE_MS = 15_000;
export const NOTIFY_COOLDOWN_MS = 60_000;

export function createNotifyPolicy(
  o: {
    graceMs?: number;
    cooldownMs?: number;
    /** Turns that finished before this are left alone (default: the first check). */
    startedAt?: number;
  } = {},
): {
  decide(now: number, live: LivePresence[]): string[];
  /** Sessions that finished a turn with nobody looking. */
  decideTurnDone(now: number, live: TurnPresence[]): string[];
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
  const turnNotified = new Map<string, number>();
  const turnLastPush = new Map<string, number>();
  let turnStartedAt = o.startedAt;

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
    decideTurnDone(now, live) {
      turnStartedAt ??= now;
      const out: string[] = [];
      for (const s of live) {
        const ended = s.lastTurnEndedAt;
        if (ended === undefined) continue;
        // Only a finished turn: not running again, not waiting on a question.
        if (s.state !== 'idle' || s.pending > 0) continue;
        if (s.lookingNow === true) continue;
        if (turnNotified.get(s.sessionId) === ended) continue;
        const lookedAt = Math.max(
          s.lastLookedAt ?? 0,
          s.lastVisibleAt ?? 0,
          s.seenAt ?? 0,
        );
        if (ended < turnStartedAt || lookedAt >= ended) {
          turnNotified.set(s.sessionId, ended);
          continue;
        }
        if (now - ended < grace) continue;
        const last = turnLastPush.get(s.sessionId);
        if (last !== undefined && now - last < cooldown) continue;
        turnNotified.set(s.sessionId, ended);
        turnLastPush.set(s.sessionId, now);
        out.push(s.sessionId);
      }
      return out;
    },
  };
}
