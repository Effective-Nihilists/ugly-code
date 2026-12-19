// Decide how the page attaches to a session (controller ruling 1):
//  - our own proxy task is already running -> live (attach)
//  - the index says a terminal owns it (watch_only) -> watch (never open a proxy);
//    `canTakeOver` when that is only a guess (a claude in the same folder that names no session)
//  - otherwise -> live (open a proxy)
// Also reports whether the session already exists on disk (then it must be resumed,
// even from a `?new=1` link) and its disk size when the index knows it.
import type { SessionRow } from '../../../shared/harness/types';

export interface ModeDeps {
  liveSessionIds: () => Promise<string[]>;
  listRows: (live: string[]) => Promise<SessionRow[]>;
}

export interface ResolvedMode {
  mode: 'live' | 'watch';
  /** The index has a row (a transcript) for this session. */
  exists: boolean;
  /** watch only because a claude runs in the same folder; the user may take over after a confirm. */
  canTakeOver?: boolean;
  diskBytes?: number;
}

export async function resolveSessionMode(sessionId: string, d: ModeDeps): Promise<ResolvedMode> {
  const live = await d.liveSessionIds();
  // Ask the index even when live: the row carries the disk size.
  const rows = await d.listRows(live).catch((e: unknown) => {
    if (live.includes(sessionId)) return [];
    throw e;
  });
  const row = rows.find((r) => r.sessionId === sessionId);
  const disk = row !== undefined ? { diskBytes: row.diskBytes } : {};
  const exists = row !== undefined;
  if (live.includes(sessionId)) return { mode: 'live', exists, ...disk };
  if (row?.status === 'watch_only') {
    return { mode: 'watch', exists, ...(row.maybeTerminal === true ? { canTakeOver: true } : {}), ...disk };
  }
  return { mode: 'live', exists, ...disk };
}

/** Resume whenever the session already exists; only a truly new id starts fresh. */
export function shouldResume(isNew: boolean, resolved: ResolvedMode): boolean {
  return !isNew || resolved.exists;
}
