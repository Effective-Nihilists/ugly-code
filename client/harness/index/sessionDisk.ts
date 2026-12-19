// Where Claude Code keeps a session on disk, and how big it is. Sizes come from
// lstat only: transcripts can be hundreds of MB and are never read here.
import { join } from 'node:path';

export interface StatResult {
  size: number;
  isDirectory: boolean;
}
/** lstat semantics: a symlink is reported as itself, never followed. null = missing. */
export type StatFn = (path: string) => Promise<StatResult | null>;
export type ReaddirFn = (path: string) => Promise<string[]>;

export const STAT_CONCURRENCY = 16;

const SLUG_MAX = 200;

/** The CLI's string hash (Java style, 32-bit), as base 36 of its absolute value. */
function slugHash(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return Math.abs(h).toString(36);
}

/** Folder name the CLI uses for a project: non [A-Za-z0-9] -> '-'; over 200 chars cut and hashed. */
export function projectSlug(cwd: string): string {
  const slug = cwd.replace(/[^A-Za-z0-9]/g, '-');
  return slug.length <= SLUG_MAX
    ? slug
    : `${slug.slice(0, SLUG_MAX)}-${slugHash(cwd)}`;
}

/** <config dir (CLAUDE_CONFIG_DIR, else ~/.claude)>/projects/<slug> */
export function claudeProjectDir(
  home: string,
  cwd: string,
  configDir?: string,
): string {
  return join(configDir ?? join(home, '.claude'), 'projects', projectSlug(cwd));
}

/** <id>.jsonl, <id>/ and the file-history folder of one session. */
export function claudeSessionPaths(
  home: string,
  cwd: string,
  sessionId: string,
): string[] {
  const proj = claudeProjectDir(home, cwd);
  return [
    join(proj, `${sessionId}.jsonl`),
    join(proj, sessionId),
    join(home, '.claude', 'file-history', sessionId),
  ];
}

// One process-wide limiter so a whole index pass never has more than
// STAT_CONCURRENCY stat calls in flight, however many sessions run in parallel.
let active = 0;
const waiters: (() => void)[] = [];
async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= STAT_CONCURRENCY)
    await new Promise<void>((r) => waiters.push(r));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    waiters.shift()?.();
  }
}

async function safeStat(
  path: string,
  stat: StatFn,
): Promise<StatResult | null> {
  try {
    return await limited(() => stat(path));
  } catch {
    return null;
  }
}

/** Recursive size by stat; missing or unreadable paths count 0. */
export async function pathBytes(
  path: string,
  stat: StatFn,
  readdir: ReaddirFn,
): Promise<number> {
  const st = await safeStat(path, stat);
  if (!st) return 0;
  if (!st.isDirectory) return st.size;
  let names: string[];
  try {
    names = await readdir(path);
  } catch {
    return 0;
  }
  const sizes = await Promise.all(
    names.map((n) => pathBytes(join(path, n), stat, readdir)),
  );
  return sizes.reduce((a, b) => a + b, 0);
}

/** Sum of distinct paths (join normalises trailing slashes), so nothing counts twice. */
export async function sumUnique(
  paths: string[],
  stat: StatFn,
  readdir: ReaddirFn,
): Promise<number> {
  const uniq = [...new Set(paths.map((p) => join(p)))];
  const sizes = await Promise.all(uniq.map((p) => pathBytes(p, stat, readdir)));
  return sizes.reduce((a, b) => a + b, 0);
}

/** Disk bytes of one session: transcript, its folder and its file history. */
export async function sessionDiskBytes(
  home: string,
  cwd: string,
  sessionId: string,
  stat: StatFn,
  readdir: ReaddirFn,
): Promise<number> {
  return sumUnique(claudeSessionPaths(home, cwd, sessionId), stat, readdir);
}
