// Decide how the page attaches to a session (controller ruling 1):
//  - our own proxy task is already running -> live (attach)
//  - the index says a terminal owns it (watch_only) -> watch (never open a proxy)
//  - otherwise -> live (open a proxy; resume unless the session is brand new)
// Also returns the session's disk size from the index row when it is known.
import type { SessionRow } from '../../../shared/harness/types';

export interface ModeDeps {
  liveSessionIds: () => Promise<string[]>;
  listRows: (live: string[]) => Promise<SessionRow[]>;
}

export interface ResolvedMode {
  mode: 'live' | 'watch';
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
  if (live.includes(sessionId)) return { mode: 'live', ...disk };
  return { mode: row?.status === 'watch_only' ? 'watch' : 'live', ...disk };
}
