// Who is looking at a session and since when its questions have waited: the
// part of a session proxy that push notifications read. Shared by SessionProxy
// (Claude) and CodexSessionProxy; pure, the clock is passed in.

/** A "visible" report counts as someone looking for this long (views re-report every 15 s). */
export const VIEWER_LOOKING_MS = 40_000;
/** A view that has not reported for this long is forgotten. */
const VIEWER_FORGET_MS = 10 * 60_000;

export interface ViewerReport {
  viewerId: string;
  visible: boolean;
  remote?: boolean;
}

export interface Presence {
  lookingNow: boolean;
  remoteViewers: number;
  needsYouSince?: number;
  lastLookedAt?: number;
  /**
   * The last moment a view was known to be visible: its last visible report, or
   * the moment it said it stopped. Unlike lastLookedAt it never assumes. Read
   * only for "A fork finished" pushes.
   */
  lastVisibleAt?: number;
}

export class PresenceTracker {
  /** Views (desktop pages, phones) and what each last said about itself. */
  private viewers = new Map<
    string,
    { visible: boolean; at: number; remote: boolean }
  >();
  /** When the current run of pending questions began; unset while none is pending. */
  private needsYouSince: number | undefined;
  /** Last time any view said it was visible and focused. */
  private lastLookedAt: number | undefined;
  /** Last visible report, or a visible view's report that it stopped being so. */
  private lastVisibleAt: number | undefined;

  /** A view reported itself. */
  report(v: ViewerReport, now: number): void {
    const prev = this.viewers.get(v.viewerId);
    // A view that was visible until this report was visible up to now, unless it
    // had gone quiet (a sleeping computer).
    if (
      v.visible ||
      (prev?.visible === true && now - prev.at < VIEWER_LOOKING_MS)
    )
      this.lastVisibleAt = now;
    this.viewers.set(v.viewerId, {
      visible: v.visible,
      at: now,
      remote: v.remote === true,
    });
    if (v.visible) this.lastLookedAt = now;
    // Forget views that stopped reporting long ago.
    for (const [id, x] of this.viewers)
      if (now - x.at > VIEWER_FORGET_MS) this.viewers.delete(id);
  }

  /** The number of open questions changed (or may have): starts or ends a needs-you run. */
  pending(count: number, now: number): void {
    if (count === 0) this.needsYouSince = undefined;
    else this.needsYouSince ??= now;
  }

  presence(now: number): Presence {
    let lookingNow = false;
    let remoteViewers = 0;
    for (const x of this.viewers.values()) {
      const fresh = now - x.at < VIEWER_LOOKING_MS;
      if (fresh && x.visible) lookingNow = true;
      if (fresh && x.remote) remoteViewers++;
    }
    const lastLookedAt = lookingNow ? now : this.lastLookedAt;
    return {
      lookingNow,
      remoteViewers,
      ...(this.needsYouSince !== undefined
        ? { needsYouSince: this.needsYouSince }
        : {}),
      ...(lastLookedAt !== undefined ? { lastLookedAt } : {}),
      ...(this.lastVisibleAt !== undefined
        ? { lastVisibleAt: this.lastVisibleAt }
        : {}),
    };
  }
}
