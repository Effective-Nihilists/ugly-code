// Decide how the page attaches to a session (controller ruling 1):
//  - our own proxy task is already running -> live (attach)
//  - the index says a terminal owns it (watch_only) -> watch (never open a proxy)
//  - otherwise -> live (open a proxy; resume unless the session is brand new)
import type { SessionRow } from '../../../shared/harness/types';

export interface ModeDeps {
  liveSessionIds: () => Promise<string[]>;
  listRows: (live: string[]) => Promise<SessionRow[]>;
}

export async function resolveSessionMode(sessionId: string, d: ModeDeps): Promise<'live' | 'watch'> {
  const live = await d.liveSessionIds();
  if (live.includes(sessionId)) return 'live';
  const rows = await d.listRows(live);
  const row = rows.find((r) => r.sessionId === sessionId);
  return row?.status === 'watch_only' ? 'watch' : 'live';
}
