import { basename, join } from 'node:path';
import { readdir } from 'node:fs/promises';
import {
  ReviewRequest,
  type ReviewResult,
  type ReviewProject,
} from '../../../shared/harness/codeReview';
import type { WorkReader } from '../index/sessionWorkQueries';
import { gitOut, pool } from './sessionRepos';
import { COMMIT_LOG_FORMAT, parseCommitLog } from './commitLog';

export function worktrees(out: string): ReviewProject['trees'] {
  return out.split('\0\0').flatMap((record) => {
    const fields = record.split('\0');
    const root = fields[0]?.slice('worktree '.length);
    if (
      !root ||
      fields.includes('bare') ||
      fields.some((f) => f.startsWith('prunable'))
    )
      return [];
    const branch = fields
      .find((f) => f.startsWith('branch refs/heads/'))
      ?.slice('branch refs/heads/'.length);
    return [{ root, label: branch ?? basename(root) + ' · detached' }];
  });
}

export async function codeReview(
  payload: unknown,
  read: WorkReader,
  allowed?: (root: string) => Promise<boolean>,
): Promise<ReviewResult> {
  const parsed = ReviewRequest.safeParse(payload);
  if (!parsed.success)
    return { kind: 'error', error: 'Invalid code review request' };
  const q = parsed.data;
  const run = async (args: string[]) => {
    const out = await gitOut(q.cwd, args, 10000);
    if (out === null)
      throw new Error(
        'Could not read this revision. Refresh or choose another worktree.',
      );
    return out;
  };
  try {
    if (q.kind === 'projects') {
      const work = await read(q.cwd, q.sessionId);
      const roots = new Set([
        ...q.roots,
        ...(work.checkouts ?? []),
        ...(work.history ?? []).map((c) => c.home),
      ]);
      // Include clean siblings for browsing without running git status or snapshotting each one.
      if (!(await gitOut(q.cwd, ['rev-parse', '--show-toplevel'], 3000))) {
        const dirs = await readdir(q.cwd, { withFileTypes: true });
        await pool(
          dirs.filter((d) => d.isDirectory() && !d.name.startsWith('.')),
          6,
          async (d) => {
            const dir = join(q.cwd, d.name);
            const entries = await readdir(dir).catch((): string[] => []);
            if (entries.includes('.git')) roots.add(dir);
          },
        );
      }
      const byRoot = new Map<string, ReviewProject>();
      await pool([...roots], 4, async (dir) => {
        if (allowed && !(await allowed(dir))) return;
        const out = await gitOut(
          dir,
          ['worktree', 'list', '--porcelain', '-z'],
          5000,
        );
        if (!out) return;
        const listed = worktrees(out);
        const permitted =
          allowed && (await Promise.all(listed.map((t) => allowed(t.root))));
        const trees = listed.filter((_, i) => !permitted || permitted[i]);
        const root = trees[0]?.root;
        if (!root || byRoot.has(root)) return;
        const contains = (path: string) =>
          trees.find((t) => path === t.root || path.startsWith(t.root + '/'))
            ?.root;
        const active =
          [...q.written].reverse().map(contains).find(Boolean) ??
          contains(q.cwd) ??
          trees.find((t) => work.uncommitted.has(t.root))?.root ??
          trees.find((t) => t.root !== root && work.checkouts?.includes(t.root))
            ?.root ??
          root;
        const commits = (work.history ?? [])
          .filter((c) => contains(c.home))
          .map(({ sha, subject, date }) => ({
            sha,
            subject,
            date,
            author: '',
          }));
        byRoot.set(root, { root, active, trees, commits });
      });
      return {
        kind: 'projects',
        projects: [...byRoot.values()].sort((a, b) =>
          a.root.localeCompare(b.root),
        ),
      };
    }
    if (q.kind === 'log') {
      const size = 40;
      if (!(await gitOut(q.cwd, ['rev-parse', '--verify', 'HEAD'], 3000)))
        return { kind: 'log', commits: [], more: false };
      const log = await run([
        'log',
        '--format=' + COMMIT_LOG_FORMAT.replace('%aI', '%cI'),
        '--skip=' + String(q.skip),
        '-n',
        String(size + 1),
        'HEAD',
        '--',
      ]);
      const commits = parseCommitLog(log);
      return {
        kind: 'log',
        commits: commits.slice(0, size),
        more: commits.length > size,
      };
    }
    if (
      q.path.split('/').some((p) => p === '..' || p === '.') ||
      q.path.startsWith('/')
    )
      throw new Error('Invalid file path');
    const spec = q.sha + ':' + q.path;
    if (q.kind === 'tree') {
      const out = await run(['ls-tree', '-z', spec]);
      const entries = out
        .split('\0')
        .filter(Boolean)
        .map((row) => {
          const name = row.slice(row.indexOf('\t') + 1);
          return {
            name,
            isDir: row.startsWith('040000 '),
            path: join(q.cwd, q.path, name),
          };
        })
        .sort(
          (a, b) =>
            Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name),
        );
      return { kind: 'tree', entries };
    }
    if (Number(await run(['cat-file', '-s', spec])) > 2 * 1024 * 1024)
      throw new Error('File exceeds 2 MB. Use Git diff.');
    const text = await run(['cat-file', 'blob', spec]);
    if (text.includes('\0')) throw new Error('Binary file. No source preview.');
    return { kind: 'blob', text };
  } catch (e) {
    return { kind: 'error', error: e instanceof Error ? e.message : String(e) };
  }
}
