// Where Claude Code keeps a session on disk, and how big it is. Sizes come from
// lstat only: transcripts can be hundreds of MB and are never read here.
import { join } from 'node:path';

export interface StatResult {
  size: number;
  isDirectory: boolean;
  mtimeMs: number;
}
/** lstat semantics: a symlink is reported as itself, never followed. null = missing. */
export type StatFn = (path: string) => Promise<StatResult | null>;
export type ReaddirFn = (path: string) => Promise<string[]>;

export const STAT_CONCURRENCY = 16;

/** ~/.claude/projects/<cwd with every non [A-Za-z0-9] char as '-'> */
export function claudeProjectDir(home: string, cwd: string): string {
  return join(home, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
}

/** <id>.jsonl, <id>/ and the file-history folder of one session. */
export function claudeSessionPaths(home: string, cwd: string, sessionId: string): string[] {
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
  if (active >= STAT_CONCURRENCY) await new Promise<void>((r) => waiters.push(r));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    waiters.shift()?.();
  }
}

async function safeStat(path: string, stat: StatFn): Promise<StatResult | null> {
  try {
    return await limited(() => stat(path));
  } catch {
    return null;
  }
}

/** Recursive size by stat; missing or unreadable paths count 0. */
export async function pathBytes(path: string, stat: StatFn, readdir: ReaddirFn): Promise<number> {
  const st = await safeStat(path, stat);
  if (!st) return 0;
  if (!st.isDirectory) return st.size;
  let names: string[];
  try {
    names = await readdir(path);
  } catch {
    return 0;
  }
  const sizes = await Promise.all(names.map((n) => pathBytes(join(path, n), stat, readdir)));
  return sizes.reduce((a, b) => a + b, 0);
}

/** Sum of distinct paths (join normalises trailing slashes), so nothing counts twice. */
export async function sumUnique(paths: string[], stat: StatFn, readdir: ReaddirFn): Promise<number> {
  const uniq = [...new Set(paths.map((p) => join(p)))];
  const sizes = await Promise.all(uniq.map((p) => pathBytes(p, stat, readdir)));
  return sizes.reduce((a, b) => a + b, 0);
}

/** Disk bytes of one session plus the transcript mtime (0 when it is missing). */
export async function sessionDiskInfo(
  home: string,
  cwd: string,
  sessionId: string,
  stat: StatFn,
  readdir: ReaddirFn,
): Promise<{ bytes: number; mtimeMs: number }> {
  const paths = claudeSessionPaths(home, cwd, sessionId);
  const [bytes, jsonl] = await Promise.all([
    sumUnique(paths, stat, readdir),
    safeStat(paths[0], stat),
  ]);
  return { bytes, mtimeMs: jsonl?.mtimeMs ?? 0 };
}
