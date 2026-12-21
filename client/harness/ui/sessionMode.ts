// Every session opens through a proxy task (start one, or attach to the running one).
// The index tells whether the session already exists on disk (then it must be
// resumed, even from a `?new=1` link) and its disk size.
import type { SessionRow } from '../../../shared/harness/types';

export interface ResolveDeps {
  liveSessionIds: () => Promise<string[]>;
  listRows: (live: string[]) => Promise<SessionRow[]>;
}

export interface ResolvedSession {
  /** The index has a row (a transcript) for this session. */
  exists: boolean;
  diskBytes?: number;
  /** A fork's folder now: a link from before Keep names a worktree that is gone. */
  cwd?: string;
}

export async function resolveSession(
  sessionId: string,
  d: ResolveDeps,
): Promise<ResolvedSession> {
  const live = await d.liveSessionIds();
  const rows = await d.listRows(live).catch((e: unknown) => {
    // Our proxy already runs it, so attaching works without the index.
    if (live.includes(sessionId)) return [];
    throw e;
  });
  const row = rows.find((r) => r.sessionId === sessionId);
  if (row === undefined) return { exists: false };
  return {
    exists: true,
    diskBytes: row.diskBytes,
    ...(row.fork !== undefined && row.cwd !== '' ? { cwd: row.cwd } : {}),
  };
}

/** Resume whenever the session already exists; only a truly new id starts fresh. */
export function shouldResume(
  isNew: boolean,
  resolved: ResolvedSession,
): boolean {
  return !isNew || resolved.exists;
}
