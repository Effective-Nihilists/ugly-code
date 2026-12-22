// Folder browsing and local repo discovery for the New session picker. Runs in
// the harness-index task (node), so it uses node:fs directly. Only folder names,
// `.git` markers and `.git/HEAD` are read; never file contents otherwise.
import { lstat, readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  isAbsolutePath,
  normalize,
  repoName,
} from '../../../shared/harness/paths';

export interface FolderEntry {
  name: string;
  isDir: boolean;
  isRepo: boolean;
  branch?: string;
}

export interface FolderListing {
  path: string;
  parent: string | null;
  isRepo: boolean;
  branch?: string;
  entries: FolderEntry[];
}

export interface ScannedRepo {
  path: string;
  name: string;
  branch?: string;
  /** Last git activity (mtime of .git/HEAD or .git/index), ms. */
  mtime: number;
}

export interface FoundRepo {
  path: string;
  name: string;
  branch?: string;
  lastUsed?: number;
  mtime?: number;
}

export interface ScanRoot {
  path: string;
  maxDepth: number;
}

export interface ScanOptions {
  roots: (string | ScanRoot)[];
  /** Depth for roots given as plain strings. */
  maxDepth: number;
  cap: number;
  timeBudgetMs: number;
}

export interface ScanResult {
  repos: ScannedRepo[];
  timedOut: boolean;
  capped: boolean;
}

/** Folder names never descended into while scanning. */
const SKIP = new Set([
  'node_modules',
  'Library',
  'Applications',
  'Pictures',
  'Movies',
  'Music',
  'Public',
  'vendor',
  'dist',
  'build',
  'target',
  'Pods',
  'DerivedData',
]);

const LIST_LIMIT = 2000;
const SCAN_CONCURRENCY = 16;

export function defaultScanRoots(home: string): ScanRoot[] {
  const sub = [
    'Documents',
    'Documents/GitHub',
    'code',
    'src',
    'projects',
    'Developer',
    'dev',
    'repos',
    'work',
    'git',
    'GitHub',
  ];
  return [
    { path: home, maxDepth: 2 },
    ...sub.map((s) => ({ path: join(home, s), maxDepth: 3 })),
  ];
}

export async function isGitRepo(dir: string): Promise<boolean> {
  try {
    await lstat(join(dir, '.git'));
    return true;
  } catch {
    return false;
  }
}

/** Directory of the repo's git metadata (.git, or the gitdir a worktree's .git file names). */
async function gitDirOf(dir: string): Promise<string | null> {
  const dotGit = join(dir, '.git');
  try {
    const st = await lstat(dotGit);
    if (st.isDirectory()) return dotGit;
    const m = /^gitdir:\s*(.+)$/m.exec(await readFile(dotGit, 'utf8'));
    if (!m) return null;
    const gd = m[1].trim();
    return isAbsolutePath(gd) ? gd : join(dir, gd);
  } catch {
    return null;
  }
}

/** Current branch from HEAD; undefined when detached or not a repo. */
export async function readBranch(dir: string): Promise<string | undefined> {
  const gd = await gitDirOf(dir);
  if (gd === null) return undefined;
  try {
    const m = /^ref:\s*refs\/heads\/(.+)$/m.exec(
      await readFile(join(gd, 'HEAD'), 'utf8'),
    );
    return m ? m[1].trim() : undefined;
  } catch {
    return undefined;
  }
}

async function repoMtime(dir: string): Promise<number> {
  const gd = await gitDirOf(dir);
  if (gd === null) return 0;
  let best = 0;
  for (const f of ['HEAD', 'index', 'FETCH_HEAD']) {
    try {
      best = Math.max(best, (await stat(join(gd, f))).mtimeMs);
    } catch {
      /* absent */
    }
  }
  return best;
}

async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

/** Visible subfolder names (symlinks to folders included), unsorted. */
async function subfolders(dir: string): Promise<string[]> {
  const ents = await readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const e of ents) {
    if (e.name.startsWith('.')) continue;
    if (e.isDirectory()) out.push(e.name);
    else if (e.isSymbolicLink() && (await isDirectory(join(dir, e.name))))
      out.push(e.name);
  }
  return out;
}

function parentOf(p: string): string | null {
  if (p === '/') return null;
  const i = p.lastIndexOf('/');
  return i <= 0 ? '/' : p.slice(0, i);
}

/** One folder's subfolders, git repos marked. Throws when it is missing or unreadable. */
export async function listFolder(path: string): Promise<FolderListing> {
  const p = normalize(path) || '/';
  if (!(await isDirectory(p))) throw new Error(`Folder not found: ${p}`);
  const names = (await subfolders(p))
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    .slice(0, LIST_LIMIT);
  const entries = await Promise.all(
    names.map(async (name): Promise<FolderEntry> => {
      const full = join(p, name);
      if (!(await isGitRepo(full))) return { name, isDir: true, isRepo: false };
      const branch = await readBranch(full);
      return {
        name,
        isDir: true,
        isRepo: true,
        ...(branch !== undefined ? { branch } : {}),
      };
    }),
  );
  const isRepo = await isGitRepo(p);
  const branch = isRepo ? await readBranch(p) : undefined;
  return {
    path: p,
    parent: parentOf(p),
    isRepo,
    ...(branch !== undefined ? { branch } : {}),
    entries,
  };
}

/**
 * Breadth-first search for git repos under the roots. Skips hidden folders,
 * node_modules, Library, worktree folders and the like; never descends into a
 * repo. Stops at `cap` repos or when the time budget runs out.
 */
export async function scanRepos(o: ScanOptions): Promise<ScanResult> {
  const deadline = Date.now() + o.timeBudgetMs;
  const seen = new Set<string>();
  const repos: ScannedRepo[] = [];
  // Set from inside visit(); an object so the loop's checks are not narrowed away.
  const stop = { timedOut: false, capped: false };
  let queue: { path: string; depth: number; max: number }[] = o.roots.map(
    (r) =>
      typeof r === 'string'
        ? { path: normalize(r), depth: 0, max: o.maxDepth }
        : { path: normalize(r.path), depth: 0, max: r.maxDepth },
  );

  const visit = async (item: {
    path: string;
    depth: number;
    max: number;
  }): Promise<{ path: string; depth: number; max: number }[]> => {
    if (Date.now() >= deadline) {
      stop.timedOut = true;
      return [];
    }
    if (repos.length >= o.cap) {
      stop.capped = true;
      return [];
    }
    if (item.depth > 0 && (await isGitRepo(item.path))) {
      if (repos.length >= o.cap) {
        stop.capped = true;
        return [];
      }
      const entry: ScannedRepo = {
        path: item.path,
        name: repoName(item.path),
        mtime: 0,
      };
      repos.push(entry);
      const [branch, mtime] = await Promise.all([
        readBranch(item.path),
        repoMtime(item.path),
      ]);
      if (branch !== undefined) entry.branch = branch;
      entry.mtime = mtime;
      return [];
    }
    if (item.depth >= item.max) return [];
    let names: string[];
    try {
      names = await subfolders(item.path);
    } catch {
      return [];
    }
    return names
      .filter((n) => !SKIP.has(n))
      .map((n) => ({
        path: join(item.path, n),
        depth: item.depth + 1,
        max: item.max,
      }));
  };

  while (queue.length > 0) {
    if (Date.now() >= deadline) {
      stop.timedOut = true;
      break;
    }
    if (repos.length >= o.cap) {
      stop.capped = true;
      break;
    }
    const level = queue.filter((q) => {
      if (seen.has(q.path)) return false;
      seen.add(q.path);
      return true;
    });
    const next: typeof queue = [];
    for (let i = 0; i < level.length; i += SCAN_CONCURRENCY) {
      const batch = await Promise.all(
        level.slice(i, i + SCAN_CONCURRENCY).map(visit),
      );
      for (const b of batch) next.push(...b);
      if (stop.timedOut || stop.capped) break;
    }
    if (stop.timedOut || stop.capped) break;
    queue = next;
  }
  return {
    repos: repos.slice(0, o.cap),
    timedOut: stop.timedOut,
    capped: stop.capped,
  };
}

/** The last folder used when it still exists as a folder, otherwise home. */
export async function resolveStartFolder(
  last: string | null,
  home: string,
): Promise<string> {
  if (last === null || last === '' || !last.startsWith('/')) return home;
  return (await isDirectory(last)) ? normalize(last) : home;
}

/**
 * Session folders first (most recently used first), then scanned repos by git
 * activity. Each path appears once; a scanned repo keeps its branch.
 */
export function rankRepos(
  scanned: ScannedRepo[],
  sessions: { cwd: string; lastActive: number }[],
): FoundRepo[] {
  const byPath = new Map(scanned.map((r) => [r.path, r]));
  const lastUsed = new Map<string, number>();
  for (const s of sessions) {
    if (s.cwd === '') continue;
    const p = normalize(s.cwd);
    lastUsed.set(p, Math.max(lastUsed.get(p) ?? 0, s.lastActive));
  }
  const used: FoundRepo[] = [...lastUsed.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([path, t]) => {
      const s = byPath.get(path);
      return {
        path,
        name: repoName(path),
        lastUsed: t,
        ...(s?.branch !== undefined ? { branch: s.branch } : {}),
        ...(s ? { mtime: s.mtime } : {}),
      };
    });
  const rest: FoundRepo[] = scanned
    .filter((r) => !lastUsed.has(r.path))
    .sort((a, b) => b.mtime - a.mtime)
    .map((r) => ({
      path: r.path,
      name: r.name,
      mtime: r.mtime,
      ...(r.branch !== undefined ? { branch: r.branch } : {}),
    }));
  return [...used, ...rest];
}
