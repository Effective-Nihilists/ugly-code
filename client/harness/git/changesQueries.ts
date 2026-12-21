// Handlers behind the harness-index task's `turns`, `diff` and `commits` calls. The
// snapshot code needs node:fs/node:os, so it can only run in the task, not the page.
// Every payload is validated with safeParse: bad input is an error result, not a throw.
import {
  ChangesCommitsPayloadSchema,
  ChangesDiffPayloadSchema,
  ChangesTurnsPayloadSchema,
  SessionReposPayloadSchema,
} from '../../../shared/harness/schemas';
import { git } from '../../studio/agent/finish/gitExec';
import {
  COMMIT_LOG_FORMAT,
  parseCommitLog,
  type CommitInfo,
} from './commitLog';
import { mergeWork, type WorkReader } from '../index/sessionWorkQueries';
import {
  discoverSessionRepos,
  gitOut,
  type SessionRepos,
} from './sessionRepos';
import { diffForScope, listTurnSnapshots, writtenDiff } from './turnSnapshots';

const REPO_MS = 5000;
export const MAX_DIFF_CHARS = 2 * 1024 * 1024;

interface ErrorReply {
  error: string;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Cap diff text; cut at a line boundary so the parser never sees half a line. */
export function capDiff(
  diff: string,
  max: number = MAX_DIFF_CHARS,
): { diff: string; truncated?: true } {
  if (diff.length <= max) return { diff };
  const cut = diff.lastIndexOf('\n', max);
  return { diff: diff.slice(0, cut + 1), truncated: true };
}

/** A file's part of a diff without its lines (and without binary data). */
function headOnly(file: string): string {
  const at = file.search(/^@@ /m);
  return at < 0 ? file : file.slice(0, at);
}

/**
 * Like capDiff, but keeps every file listed as long as it can: the longest files lose
 * their lines first, and only then is the end cut.
 */
export function fitDiff(
  diff: string,
  max: number = MAX_DIFF_CHARS,
): { diff: string; truncated?: true } {
  if (diff.length <= max) return { diff };
  const parts = diff.split(/^(?=diff --git )/m);
  let over = diff.length - max;
  const longest = parts
    .map((p, i) => ({ i, n: p.length }))
    .sort((a, b) => b.n - a.n);
  for (const { i } of longest) {
    if (over <= 0) break;
    const head = headOnly(parts[i]);
    over -= parts[i].length - head.length;
    parts[i] = head;
  }
  return { ...capDiff(parts.join(''), max), truncated: true };
}

export async function handleTurns(p: unknown): Promise<number[] | ErrorReply> {
  const r = ChangesTurnsPayloadSchema.safeParse(p);
  if (!r.success) return { error: 'Invalid turns request' };
  try {
    return await listTurnSnapshots(r.data.cwd, r.data.sessionId);
  } catch (e) {
    return { error: message(e) };
  }
}

export interface DiffReply {
  diff: string | null;
  truncated?: true;
  /** 'written' scope: files of `diff` whose changes are all in commits. */
  committed?: string[];
}

/** The committed files a (cut) diff still shows. */
export function committedIn(diff: string, committed: string[]): string[] {
  const shown = new Set(
    [...diff.matchAll(/^diff --git .*$/gm)].map((m) => m[0]),
  );
  return committed.filter((c) => shown.has(`diff --git a/${c} b/${c}`));
}

/** With `work`, 'written' covers the session's commits and shell writes too. */
export async function handleDiff(
  p: unknown,
  work?: WorkReader,
): Promise<DiffReply | ErrorReply> {
  const r = ChangesDiffPayloadSchema.safeParse(p);
  if (!r.success) return { error: 'Invalid diff request' };
  try {
    const { sessionCwd } = r.data;
    if (
      r.data.scope.kind === 'written' &&
      work !== undefined &&
      sessionCwd !== undefined
    ) {
      const w = await work(sessionCwd, r.data.sessionId);
      const d = await writtenDiff(
        r.data.cwd,
        mergeWork(r.data.scope.paths, w),
        w,
      );
      if (d === null) return { diff: null };
      const cut = fitDiff(d.diff);
      return { ...cut, committed: committedIn(cut.diff, d.committed) };
    }
    const d = await diffForScope(r.data.cwd, r.data.sessionId, r.data.scope);
    return d === null ? { diff: null } : capDiff(d);
  } catch (e) {
    return { error: message(e) };
  }
}

export async function handleCommits(
  p: unknown,
): Promise<CommitInfo[] | ErrorReply> {
  const r = ChangesCommitsPayloadSchema.safeParse(p);
  if (!r.success) return { error: 'Invalid commits request' };
  try {
    const out = await git(r.data.cwd, [
      'log',
      '-n',
      '20',
      `--format=${COMMIT_LOG_FORMAT}`,
    ]);
    // An unborn branch or a non-repo is "no commits", not an error.
    return out.code === 0 ? parseCommitLog(out.stdout) : [];
  } catch (e) {
    return { error: message(e) };
  }
}

export async function handleRepos(
  p: unknown,
  work?: WorkReader,
): Promise<SessionRepos | ErrorReply> {
  const r = SessionReposPayloadSchema.safeParse(p);
  if (!r.success) return { error: 'Invalid repos request' };
  try {
    const { cwd, paths, sessionId } = r.data;
    // In a repo the answer is that repo; only a folder of repos needs the work.
    const inRepo =
      (await gitOut(cwd, ['rev-parse', '--show-toplevel'], REPO_MS)) !== null;
    if (work === undefined || sessionId === undefined || inRepo)
      return await discoverSessionRepos(cwd, paths);
    const all = await work(cwd, sessionId).then(
      (w) => mergeWork(paths, w),
      (e: unknown) => {
        console.warn('harness: reading the session work failed', e);
        return paths;
      },
    );
    return await discoverSessionRepos(cwd, all);
  } catch (e) {
    return { error: message(e) };
  }
}
