// Every session opens through a proxy task (start one, or attach to the running one).
// The index tells whether the session already exists on disk (then it must be
// resumed, even from a `?new=1` link) and its disk size.
import { withTimeout } from '../proxy/withTimeout';
import type { SessionRow } from '../../../shared/harness/types';

export interface ResolveDeps {
  /** Existing links always resume. New links must check disk before starting. */
  resumeOnly?: boolean;
  cachedRow?: SessionRow | undefined;
  liveSessionIds: () => Promise<string[]>;
  listRows: (live: string[]) => Promise<SessionRow[]>;
}

export interface ResolvedSession {
  /** The index has a row (a transcript) for this session. */
  exists: boolean;
  guardianOwner?: { sessionId: string; cwd: string };
  diskBytes?: number;
  /** A fork's folder now: a link from before Keep names a worktree that is gone. */
  cwd?: string;
}

export async function resolveSession(
  sessionId: string,
  d: ResolveDeps,
): Promise<ResolvedSession> {
  const live = await d.liveSessionIds();
  const running = live.includes(sessionId);
  // Disk metadata is optional for a resume. Prefer fresh fork locations,
  // then the last sidebar row if the index is busy scanning other sessions.
  const scan = d.listRows(live);
  const rows =
    running || d.resumeOnly
      ? await withTimeout(scan, 1000).catch(() =>
          d.cachedRow ? [d.cachedRow] : [],
        )
      : await scan;
  const row = rows.find((r) => r.sessionId === sessionId);
  if (row === undefined) {
    const owner = rows.find(
      (r) => r.harness === 'codex' && r.guardianIds?.includes(sessionId),
    );
    return owner
      ? {
          exists: true,
          guardianOwner: { sessionId: owner.sessionId, cwd: owner.cwd },
        }
      : { exists: running };
  }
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
