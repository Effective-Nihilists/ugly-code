// Session index logic with injected IO, so the task file stays a thin shell.
import type { ForkRecord } from '../../../shared/harness/forks';
import type { SessionRow } from '../../../shared/harness/types';
import { rowTitle } from '../../../shared/harness/title';
import { mainFolderOf } from '../ui/compareModel';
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
  /** Up to `length` bytes of a file from byte `start`, as UTF-8. */
  readRange: ReadRangeFn;
  /** Fork records and a path check; rows of forks get `fork` and their worktree cwd. */
  forks?: ForkRowDeps;
}

export interface ForkRowDeps {
  records: () => Promise<ForkRecord[]>;
  exists: (path: string) => Promise<boolean>;
}

/**
 * Marks rows that are forks (any harness). An active fork whose worktree is
 * on disk runs there; otherwise it reopens in the folder it was forked from, or
 * (that folder was another fork's worktree, now gone) in the main checkout.
 */
export async function annotateForks(
  rows: SessionRow[],
  f: ForkRowDeps,
): Promise<SessionRow[]> {
  let records: ForkRecord[];
  try {
    records = await f.records();
  } catch (e) {
    // An unreadable forks.json must never hide the session list.
    console.error('harness-index: reading fork records failed', e);
    return rows;
  }
  if (records.length === 0) return rows;
  const byId = new Map(records.map((r) => [r.forkId, r]));
  const titles = new Map(rows.map((r) => [r.sessionId, r.title]));
  return Promise.all(
    rows.map(async (row) => {
      const rec = byId.get(row.sessionId);
      if (!rec) return row;
      const sourceTitle = titles.get(rec.sourceSessionId);
      const live = rec.status === 'active' && (await f.exists(rec.worktree));
      return {
        ...row,
        cwd: live
          ? rec.cwd
          : (await f.exists(rec.sourceCwd))
            ? rec.sourceCwd
            : mainFolderOf(rec),
        fork: {
          sourceSessionId: rec.sourceSessionId,
          rootSessionId: rec.rootSessionId,
          status: rec.status,
          createdAt: rec.createdAt,
          repoRoot: rec.repoRoot,
          ...(sourceTitle !== undefined ? { sourceTitle } : {}),
        },
      };
    }),
  );
}

export type ReadRangeFn = (
  path: string,
  start: number,
  length: number,
) => Promise<string>;

const TAIL_CHUNK = 64 * 1024;
const TAIL_MAX = 4 * 1024 * 1024;

/** One transcript record, if it is a real message: its time in ms, else null. */
function messageTime(text: string): number | null {
  // Cheap filter first: most tail records are metadata the CLI appends.
  if (!text.includes('"timestamp"')) return null;
  let r: unknown;
  try {
    r = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof r !== 'object' || r === null) return null;
  const o = r as { type?: unknown; timestamp?: unknown; isMeta?: unknown };
  if (o.type !== 'user' && o.type !== 'assistant') return null;
  if (o.isMeta === true || typeof o.timestamp !== 'string') return null;
  const t = Date.parse(o.timestamp);
  return Number.isFinite(t) ? t : null;
}

/**
 * When the session last had a message (a prompt, a reply or a tool result),
 * read from the transcript's tail. The file's mtime is not that: the CLI
 * appends metadata (cost, routing, bridge records) when a process opens or
 * exits a session, so an idle session's file keeps getting newer.
 * Reads back in chunks up to TAIL_MAX; null when no message is found there.
 */
export async function lastMessageAt(
  path: string,
  size: number,
  read: ReadRangeFn,
): Promise<number | null> {
  let end = size;
  let carry = ''; // the start of a record cut by the previous chunk
  while (end > 0 && size - end < TAIL_MAX) {
    const start = Math.max(0, end - TAIL_CHUNK);
    const text = (await read(path, start, end - start)) + carry;
    const lines = text.split('\n');
    // The first piece may be cut, unless the chunk starts the file.
    carry = start > 0 ? (lines.shift() ?? '') : '';
    for (let i = lines.length - 1; i >= 0; i--) {
      const t = messageTime(lines[i] ?? '');
      if (t !== null) return t;
    }
    end = start;
  }
  return null;
}

// Last message time per transcript, keyed on its size and mtime so a poll only
// reads files that changed. The index task is one long-lived local process.
const activityCache = new Map<
  string,
  { size: number; mtime: number; at: number | null }
>();

async function lastActiveOf(d: IndexDeps, s: SdkSessionLite): Promise<number> {
  if (!s.cwd) return s.lastModified;
  const [jsonl] = claudeSessionPaths(d.home, s.cwd, s.sessionId);
  try {
    const st = await d.stat(jsonl);
    if (!st || st.isDirectory) return s.lastModified;
    const hit = activityCache.get(jsonl);
    let at: number | null;
    if (hit?.size === st.size && hit.mtime === s.lastModified) {
      at = hit.at;
    } else {
      at = await lastMessageAt(jsonl, st.size, d.readRange);
      activityCache.set(jsonl, { size: st.size, mtime: s.lastModified, at });
    }
    // No message yet (a brand-new session): the file time is all there is.
    return at ?? s.lastModified;
  } catch {
    return s.lastModified;
  }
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
  const active = await Promise.all(sessions.map((s) => lastActiveOf(d, s)));
  // Forget transcripts that are gone (deleted or moved sessions).
  const current = new Set(
    sessions.flatMap((s) =>
      s.cwd ? [claudeSessionPaths(d.home, s.cwd, s.sessionId)[0]] : [],
    ),
  );
  for (const k of activityCache.keys())
    if (!current.has(k)) activityCache.delete(k);
  const liveIds = new Set(live);
  const rows = sessions.map((s, i) => ({
    sessionId: s.sessionId,
    harness: 'claude' as const,
    title: rowTitle(s),
    cwd: s.cwd ?? '',
    ...(s.gitBranch !== undefined ? { branch: s.gitBranch } : {}),
    lastActive: active[i] ?? s.lastModified,
    diskBytes: bytes[i],
    // Only our own proxies count as running; homeModel refines idle to working / needs_you.
    status: liveIds.has(s.sessionId)
      ? ('idle' as const)
      : ('not_running' as const),
  }));
  return d.forks ? annotateForks(rows, d.forks) : rows;
}

export function totalsOf(rows: SessionRow[]): {
  claudeBytes: number;
  codexBytes: number;
  sessionsOver50MB: number;
} {
  const bytes = (h: SessionRow['harness']) =>
    rows.reduce((a, r) => a + (r.harness === h ? r.diskBytes : 0), 0);
  return {
    claudeBytes: bytes('claude'),
    codexBytes: bytes('codex'),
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
  o: {
    /** More project folders the session's files may sit under. */
    alsoDirs?: string[];
    /** The repo whose refs/ugly-code/<id> to prune; default cwd. */
    refsCwd?: string;
  } = {},
): Promise<{ ok: boolean }> {
  if (!SESSION_ID_RE.test(sessionId)) return { ok: false };
  if (live.includes(sessionId)) return { ok: false };
  await d.deleteSdkSession(sessionId, cwd);
  // paths[0] (the jsonl) is removed by the SDK; the folders are ours to clear.
  const folders = new Set(
    [cwd, ...(o.alsoDirs ?? [])].flatMap((dir) =>
      claudeSessionPaths(d.home, dir, sessionId).slice(1),
    ),
  );
  for (const p of folders) await d.rm(p, { recursive: true, force: true });
  try {
    await d.pruneRefs(o.refsCwd ?? cwd, sessionId);
  } catch (e) {
    console.warn('harness-index: pruning snapshot refs failed', e);
  }
  return { ok: true };
}
