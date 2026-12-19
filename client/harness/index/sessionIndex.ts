// Session index logic with injected IO, so the task file stays a thin shell.
import type { SessionRow } from '../../../shared/harness/types';
import { claudeSessionPaths, sessionDiskInfo, type ReaddirFn, type StatFn } from './sessionDisk';
import { findWatchedSessions } from './watchDetect';

export interface SdkSessionLite {
  sessionId: string;
  summary: string;
  customTitle?: string;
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
  runPs: () => Promise<string>;
  now: () => number;
  deleteSdkSession: (sessionId: string, cwd: string) => Promise<void>;
  rm: (path: string, o: { recursive: true; force: true }) => Promise<void>;
}

export const SESSION_ID_RE = /^[0-9a-f-]{8,64}$/i;
const OVER = 50 * 1024 * 1024;

async function safePs(d: IndexDeps): Promise<string> {
  try {
    return await d.runPs();
  } catch (e) {
    console.warn('harness-index: ps failed', e);
    return '';
  }
}

export async function listSessionRows(d: IndexDeps, live: string[]): Promise<SessionRow[]> {
  const [sessions, ps] = await Promise.all([d.listSessions(), safePs(d)]);
  const infos = await Promise.all(
    sessions.map(async (s) =>
      s.cwd
        ? sessionDiskInfo(d.home, s.cwd, s.sessionId, d.stat, d.readdir)
        : { bytes: s.fileSize ?? 0, mtimeMs: 0 },
    ),
  );
  const recent = new Map<string, number>();
  sessions.forEach((s, i) => recent.set(s.sessionId, infos[i].mtimeMs));
  const watched = findWatchedSessions(ps, recent, new Set(live), d.now());
  return sessions.map((s, i) => ({
    sessionId: s.sessionId,
    harness: 'claude' as const,
    title: s.customTitle ?? s.summary,
    cwd: s.cwd ?? '',
    ...(s.gitBranch !== undefined ? { branch: s.gitBranch } : {}),
    lastActive: s.lastModified,
    diskBytes: infos[i].bytes,
    status: watched.has(s.sessionId) ? ('watch_only' as const) : ('idle' as const),
  }));
}

export function totalsOf(rows: SessionRow[]): { claudeBytes: number; sessionsOver50MB: number } {
  return {
    claudeBytes: rows.reduce((a, r) => a + r.diskBytes, 0),
    sessionsOver50MB: rows.filter((r) => r.diskBytes > OVER).length,
  };
}

/**
 * Delete a session. Refuses (ok:false) a bad id, a live proxy, or one a terminal
 * process may be writing. Paths are built from the validated id and home only.
 */
export async function deleteSessionGuarded(
  d: IndexDeps,
  sessionId: string,
  cwd: string,
  live: string[],
): Promise<{ ok: boolean }> {
  if (!SESSION_ID_RE.test(sessionId)) return { ok: false };
  if (live.includes(sessionId)) return { ok: false };
  const [paths, ps] = [claudeSessionPaths(d.home, cwd, sessionId), await safePs(d)];
  const info = await sessionDiskInfo(d.home, cwd, sessionId, d.stat, d.readdir);
  const watched = findWatchedSessions(ps, new Map([[sessionId, info.mtimeMs]]), new Set(), d.now());
  if (watched.has(sessionId)) return { ok: false };
  await d.deleteSdkSession(sessionId, cwd);
  // paths[0] (the jsonl) is removed by the SDK; the folders are ours to clear.
  for (const p of paths.slice(1)) await d.rm(p, { recursive: true, force: true });
  return { ok: true };
}
