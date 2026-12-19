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
import { discoverSessionRepos, type SessionRepos } from './sessionRepos';
import { diffForScope, listTurnSnapshots } from './turnSnapshots';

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

export async function handleTurns(p: unknown): Promise<number[] | ErrorReply> {
  const r = ChangesTurnsPayloadSchema.safeParse(p);
  if (!r.success) return { error: 'Invalid turns request' };
  try {
    return await listTurnSnapshots(r.data.cwd, r.data.sessionId);
  } catch (e) {
    return { error: message(e) };
  }
}

export async function handleDiff(
  p: unknown,
): Promise<{ diff: string | null; truncated?: true } | ErrorReply> {
  const r = ChangesDiffPayloadSchema.safeParse(p);
  if (!r.success) return { error: 'Invalid diff request' };
  try {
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
): Promise<SessionRepos | ErrorReply> {
  const r = SessionReposPayloadSchema.safeParse(p);
  if (!r.success) return { error: 'Invalid repos request' };
  try {
    return await discoverSessionRepos(r.data.cwd, r.data.paths);
  } catch (e) {
    return { error: message(e) };
  }
}
