// Which git repos a session works in. A session whose cwd is inside a repo has one
// (the usual case). A session started in a folder of sibling repos (cwd not a repo)
// gets every repo it wrote to, plus the repos directly under cwd with uncommitted
// changes, bounded in count and time. Runs in the harness-index task (node).
// Read-only: git runs with GIT_OPTIONAL_LOCKS=0 so `status` never takes index.lock.
import { execFile } from 'node:child_process';
import { readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export interface RepoSummary {
  root: string;
  /** Session-written files inside this repo. */
  touched: number;
  /** Lines of `git status --porcelain` (uncommitted entries). */
  dirty: number;
}

export type SessionRepos =
  | { kind: 'single'; root: string }
  /** Repos ranked best first; partial when the time box cut the search short. */
  | { kind: 'multi'; repos: RepoSummary[]; partial: boolean };

export interface DiscoverOptions {
  maxRepos?: number;
  timeoutMs?: number;
  /** Git lookups for the folders of touched files at most. */
  maxDirs?: number;
}

export const MAX_REPOS = 40;
export const DISCOVER_TIMEOUT_MS = 5000;
const MAX_DIRS = 200;
const PARALLEL = 6;

export function gitOut(
  cwd: string,
  args: string[],
  timeoutMs: number,
): Promise<string | null> {
  if (timeoutMs <= 0) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      },
      (err, stdout) => {
        resolve(err ? null : stdout);
      },
    );
  });
}

async function isDir(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** Best first: most session-touched files, then most uncommitted entries, then path. */
export function rankRepos(repos: RepoSummary[]): RepoSummary[] {
  return [...repos].sort(
    (a, b) =>
      b.touched - a.touched ||
      b.dirty - a.dirty ||
      (a.root < b.root ? -1 : a.root > b.root ? 1 : 0),
  );
}

export async function pool<T>(
  items: T[],
  n: number,
  fn: (t: T) => Promise<void>,
): Promise<void> {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const t = items[i++];
        await fn(t);
      }
    }),
  );
}

export async function discoverSessionRepos(
  cwd: string,
  touchedPaths: string[],
  opts: DiscoverOptions = {},
): Promise<SessionRepos> {
  const maxRepos = opts.maxRepos ?? MAX_REPOS;
  const deadline = Date.now() + (opts.timeoutMs ?? DISCOVER_TIMEOUT_MS);
  const left = (): number => deadline - Date.now();
  let partial = false;

  if (left() > 0 && (await isDir(cwd))) {
    const top = await gitOut(cwd, ['rev-parse', '--show-toplevel'], left());
    if (top !== null && top.trim() !== '')
      return { kind: 'single', root: top.trim() };
  }
  if (left() <= 0) partial = true;

  const byRoot = new Map<string, RepoSummary>();
  const entry = (root: string): RepoSummary => {
    let r = byRoot.get(root);
    if (r === undefined) {
      r = { root, touched: 0, dirty: 0 };
      byRoot.set(root, r);
    }
    return r;
  };

  // 1. The repo of every file the session wrote (nearest existing folder up the path).
  const perDir = new Map<string, number>();
  for (const p of touchedPaths)
    perDir.set(dirname(p), (perDir.get(dirname(p)) ?? 0) + 1);
  const maxDirs = opts.maxDirs ?? MAX_DIRS;
  const rest: string[] = [];
  const topOf = new Map<string, string | null>();
  await pool([...perDir.keys()], PARALLEL, async (d) => {
    let dir = d;
    while (dir !== '/' && dir !== '.' && !(await isDir(dir)))
      dir = dirname(dir);
    if (left() <= 0) {
      partial = true;
      return;
    }
    let top = topOf.get(dir);
    if (top === undefined && topOf.size >= maxDirs) {
      rest.push(d);
      return;
    }
    if (top === undefined) {
      const out = await gitOut(dir, ['rev-parse', '--show-toplevel'], left());
      top = out === null || out.trim() === '' ? null : out.trim();
      topOf.set(dir, top);
    }
    if (top !== null) entry(top).touched += perDir.get(d) ?? 0;
  });
  // Past the limit, a folder counts for a repo already found around it.
  for (const d of rest) {
    const root = [...byRoot.keys()].find((r) => d.startsWith(`${r}/`));
    if (root !== undefined) entry(root).touched += perDir.get(d) ?? 0;
  }

  // 2. Repos directly under cwd (depth 1) with uncommitted changes.
  let names: string[] = [];
  try {
    names = (await readdir(cwd, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort();
  } catch {
    names = [];
  }
  const candidates: string[] = [];
  for (const n of names) {
    const root = join(cwd, n);
    if (await exists(join(root, '.git'))) candidates.push(root);
  }
  // Touched repos also get a dirty count.
  for (const r of byRoot.keys())
    if (!candidates.includes(r)) candidates.push(r);
  await pool(candidates, PARALLEL, async (root) => {
    if (left() <= 0) {
      partial = true;
      return;
    }
    const out = await gitOut(
      root,
      ['status', '--porcelain', '--untracked-files=normal'],
      left(),
    );
    if (out === null) {
      if (left() <= 0) partial = true;
      return;
    }
    const dirty = out.split('\n').filter((l) => l.trim() !== '').length;
    if (dirty > 0 || byRoot.has(root)) entry(root).dirty = dirty;
  });

  return {
    kind: 'multi',
    repos: rankRepos([...byRoot.values()]).slice(0, maxRepos),
    partial,
  };
}
