// Session index logic with injected IO, so the task file stays a thin shell.
import type { SessionRow } from '../../../shared/harness/types';
import { claudeSessionPaths, sessionDiskInfo, type ReaddirFn, type StatFn } from './sessionDisk';
import { findWatchedSessions, pidsWithoutSessionId, type WatchReason } from './watchDetect';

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
  /** `ps -axo pid=,ppid=,args=` */
  runPs: () => Promise<string>;
  /** Working directories of these pids (time-bounded; empty on failure). */
  cwdsOf: (pids: number[]) => Promise<Set<string>>;
  now: () => number;
  deleteSdkSession: (sessionId: string, cwd: string) => Promise<void>;
  rm: (path: string, o: { recursive: true; force: true }) => Promise<void>;
  /** Delete refs/ugly-code/<id>/* in the session's repo. */
  pruneRefs: (cwd: string, sessionId: string) => Promise<void>;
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

/** cwds of claude processes that name no session (plain `claude`, `-c`, the `-r` picker). */
async function idleClaudeCwds(d: IndexDeps, ps: string): Promise<Set<string>> {
  const pids = pidsWithoutSessionId(ps);
  if (pids.length === 0) return new Set();
  try {
    return await d.cwdsOf(pids);
  } catch (e) {
    console.warn('harness-index: reading process cwds failed', e);
    return new Set();
  }
}

async function watched(
  d: IndexDeps,
  sessions: { sessionId: string; cwd?: string }[],
  mtimes: number[],
  live: string[],
): Promise<Map<string, WatchReason>> {
  const ps = await safePs(d);
  const recent = new Map<string, number>();
  const cwds = new Map<string, string>();
  sessions.forEach((s, i) => {
    recent.set(s.sessionId, mtimes[i]);
    if (s.cwd) cwds.set(s.sessionId, s.cwd);
  });
  return findWatchedSessions(ps, recent, new Set(live), d.now(), await idleClaudeCwds(d, ps), cwds);
}

export async function listSessionRows(d: IndexDeps, live: string[]): Promise<SessionRow[]> {
  const sessions = await d.listSessions();
  const infos = await Promise.all(
    sessions.map(async (s) =>
      s.cwd
        ? sessionDiskInfo(d.home, s.cwd, s.sessionId, d.stat, d.readdir)
        : { bytes: s.fileSize ?? 0, mtimeMs: 0 },
    ),
  );
  const w = await watched(d, sessions, infos.map((x) => x.mtimeMs), live);
  return sessions.map((s, i) => ({
    sessionId: s.sessionId,
    harness: 'claude' as const,
    title: s.customTitle ?? s.summary,
    cwd: s.cwd ?? '',
    ...(s.gitBranch !== undefined ? { branch: s.gitBranch } : {}),
    lastActive: s.lastModified,
    diskBytes: infos[i].bytes,
    status: w.has(s.sessionId) ? ('watch_only' as const) : ('idle' as const),
    ...(w.get(s.sessionId) === 'maybe_terminal' ? { maybeTerminal: true } : {}),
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
  const paths = claudeSessionPaths(d.home, cwd, sessionId);
  const info = await sessionDiskInfo(d.home, cwd, sessionId, d.stat, d.readdir);
  // Refused also when a claude in the same folder might be this session.
  if ((await watched(d, [{ sessionId, cwd }], [info.mtimeMs], [])).has(sessionId)) return { ok: false };
  await d.deleteSdkSession(sessionId, cwd);
  // paths[0] (the jsonl) is removed by the SDK; the folders are ours to clear.
  for (const p of paths.slice(1)) await d.rm(p, { recursive: true, force: true });
  try {
    await d.pruneRefs(cwd, sessionId);
  } catch (e) {
    console.warn('harness-index: pruning snapshot refs failed', e);
  }
  return { ok: true };
}
