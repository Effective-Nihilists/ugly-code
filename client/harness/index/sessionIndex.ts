// Session index logic with injected IO, so the task file stays a thin shell.
import type { SessionRow } from '../../../shared/harness/types';
import { rowTitle } from '../../../shared/harness/title';
import {
  claudeSessionPaths,
  sessionDiskBytes,
  type ReaddirFn,
  type StatFn,
} from './sessionDisk';

export interface SdkSessionLite {
  sessionId: string;
  summary: string;
  customTitle?: string;
  firstPrompt?: string;
  lastModified: number;
  gitBranch?: string;
  cwd?: string;
  fileSize?: number;
}

export interface IndexDeps {
  home: string;
  listSessions: () => Promise<SdkSessionLite[]>;
  stat: StatFn;
  readdir: ReaddirFn;
  deleteSdkSession: (sessionId: string, cwd: string) => Promise<void>;
  rm: (path: string, o: { recursive: true; force: true }) => Promise<void>;
  /** Delete refs/ugly-code/<id>/* in the session's repo. */
  pruneRefs: (cwd: string, sessionId: string) => Promise<void>;
}

export const SESSION_ID_RE = /^[0-9a-f-]{8,64}$/i;
const OVER = 50 * 1024 * 1024;

export async function listSessionRows(
  d: IndexDeps,
  live: string[],
): Promise<SessionRow[]> {
  const sessions = await d.listSessions();
  const bytes = await Promise.all(
    sessions.map(async (s) =>
      s.cwd
        ? sessionDiskBytes(d.home, s.cwd, s.sessionId, d.stat, d.readdir)
        : (s.fileSize ?? 0),
    ),
  );
  const liveIds = new Set(live);
  return sessions.map((s, i) => ({
    sessionId: s.sessionId,
    harness: 'claude' as const,
    title: rowTitle(s),
    cwd: s.cwd ?? '',
    ...(s.gitBranch !== undefined ? { branch: s.gitBranch } : {}),
    lastActive: s.lastModified,
    diskBytes: bytes[i],
    // Only our own proxies count as running; homeModel refines idle to working / needs_you.
    status: liveIds.has(s.sessionId)
      ? ('idle' as const)
      : ('not_running' as const),
  }));
}

export function totalsOf(rows: SessionRow[]): {
  claudeBytes: number;
  sessionsOver50MB: number;
} {
  return {
    claudeBytes: rows.reduce((a, r) => a + r.diskBytes, 0),
    sessionsOver50MB: rows.filter((r) => r.diskBytes > OVER).length,
  };
}

/**
 * Delete a session. Refuses (ok:false) a bad id or one our own proxy is running.
 * Paths are built from the validated id and home only.
 */
export async function deleteSessionGuarded(
  d: IndexDeps,
  sessionId: string,
  cwd: string,
  live: string[],
): Promise<{ ok: boolean }> {
  if (!SESSION_ID_RE.test(sessionId)) return { ok: false };
  if (live.includes(sessionId)) return { ok: false };
  const paths = claudeSessionPaths(d.home, cwd, sessionId);
  await d.deleteSdkSession(sessionId, cwd);
  // paths[0] (the jsonl) is removed by the SDK; the folders are ours to clear.
  for (const p of paths.slice(1))
    await d.rm(p, { recursive: true, force: true });
  try {
    await d.pruneRefs(cwd, sessionId);
  } catch (e) {
    console.warn('harness-index: pruning snapshot refs failed', e);
  }
  return { ok: true };
}
