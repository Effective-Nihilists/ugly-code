/**
 * Git side of forks: detached worktrees outside the repo, working trees as
 * tree objects, compare stats and Keep. Nothing here touches the main repo's
 * index, HEAD, branches or `git status`. Design:
 * docs/superpowers/specs/2026-12-20-harness-ui-forks-design.md
 */
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type {
  ForkDiff,
  ForkFile,
  ForkKeepResult,
  ForkSide,
} from '../../../shared/harness/forks';
import type { SkipReason } from '../../../shared/harness/types';
import { git } from '../../studio/agent/finish/gitExec';
import { capDiff } from './changesQueries';
import {
  GITLINK,
  applyFromSource,
  commitTree,
  largeUntracked,
  parentBlocker,
  recordRecovery,
  refExists,
  topLevel,
  treeEntries,
  turnEndRef,
  unsavedPaths,
  workingTreeSha,
} from './turnSnapshots';

const SETTINGS_LOCAL = join('.claude', 'settings.local.json');

async function run(cwd: string, args: string[]): Promise<string> {
  const r = await git(cwd, args);
  if (r.code !== 0) {
    throw new Error(
      `git ${args.join(' ')} failed (${r.code}): ${r.stderr.trim()}`,
    );
  }
  return r.stdout;
}

export function forkBaseRef(forkId: string): string {
  return `refs/ugly-code/${forkId}/fork-base`;
}

/** The repo's top level, or null when `cwd` is not in a git repo. */
export async function repoRootOf(cwd: string): Promise<string | null> {
  try {
    const r = await git(cwd, ['rev-parse', '--show-toplevel']);
    const top = r.stdout.trim();
    return r.code === 0 && top ? top : null;
  } catch {
    return null;
  }
}

/** Turn n's end snapshot, else a snapshot commit of the working tree now. */
export async function forkBase(
  repo: string,
  sessionId: string,
  turn: number,
): Promise<{ commit: string; isTurnEnd: boolean }> {
  const end = turnEndRef(sessionId, turn);
  if (await refExists(repo, end)) {
    const commit = (
      await run(repo, ['rev-parse', '--verify', `${end}^{commit}`])
    ).trim();
    return { commit, isTurnEnd: true };
  }
  const tree = await workingTreeSha(repo);
  const commit = await commitTree(repo, tree, 'ugly-code fork base');
  return { commit, isTurnEnd: false };
}

/** Detached worktree at `path` on `commit`, base pinned, local settings copied. */
export async function addForkWorktree(
  repo: string,
  path: string,
  commit: string,
  forkId: string,
): Promise<void> {
  mkdirSync(dirname(path), { recursive: true });
  await run(repo, ['worktree', 'add', '--detach', path, commit]);
  try {
    await run(repo, ['update-ref', forkBaseRef(forkId), commit]);
    const top = await topLevel(repo);
    const settings = join(top, SETTINGS_LOCAL);
    if (existsSync(settings)) {
      mkdirSync(join(path, '.claude'), { recursive: true });
      copyFileSync(settings, join(path, SETTINGS_LOCAL));
    }
  } catch (e) {
    // Leave no half-made fork behind.
    await removeForkWorktree(repo, path).catch(() => undefined);
    throw e;
  }
}

/** `path` and its form with the parent's symlinks resolved (git may store either). */
function pathForms(path: string): Set<string> {
  const forms = new Set([path]);
  try {
    forms.add(join(realpathSync(dirname(path)), basename(path)));
  } catch {
    // parent gone: only the given form
  }
  return forms;
}

async function isListedWorktree(repo: string, path: string): Promise<boolean> {
  const out = await run(repo, ['worktree', 'list', '--porcelain', '-z']);
  const forms = pathForms(path);
  return out
    .split('\0')
    .some((l) => l.startsWith('worktree ') && forms.has(l.slice(9)));
}

/**
 * Remove the worktree and prune its admin files. Fine when already gone;
 * throws with git's message when the worktree is still listed afterwards.
 */
export async function removeForkWorktree(
  repo: string,
  path: string,
): Promise<void> {
  const r = await git(repo, ['worktree', 'remove', '--force', path]);
  await git(repo, ['worktree', 'prune']);
  if (await isListedWorktree(repo, path)) {
    throw new Error(
      `Could not remove the fork's worktree ${path}: ${r.stderr.trim()}`,
    );
  }
}

/** The working tree of `dir` (untracked non-ignored included) as a tree sha. */
export function treeOf(dir: string): Promise<string> {
  return workingTreeSha(dir);
}

/** Per-file stats base→tree; `root` makes the absolute paths. Binary is 0/0. */
export async function sideStats(
  repo: string,
  base: string,
  tree: string,
  root: string,
): Promise<ForkSide['files']> {
  const diff = (mode: string): Promise<string> =>
    run(repo, [
      'diff',
      mode,
      '-z',
      '--no-renames',
      '--no-ext-diff',
      base,
      tree,
    ]);
  const [numstat, names] = await Promise.all([
    diff('--numstat'),
    diff('--name-status'),
  ]);
  const counts = new Map<string, { added: number; removed: number }>();
  for (const rec of numstat.split('\0')) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/s.exec(rec);
    if (!m) continue;
    counts.set(m[3], {
      added: m[1] === '-' ? 0 : Number(m[1]),
      removed: m[2] === '-' ? 0 : Number(m[2]),
    });
  }
  const parts = names.split('\0');
  const files: ForkFile[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i];
    const path = parts[i + 1];
    if (!status || !path) continue;
    const kind =
      status === 'A' ? 'added' : status === 'D' ? 'deleted' : 'modified';
    const c = counts.get(path) ?? { added: 0, removed: 0 };
    files.push({ path, abs: join(root, path), kind, ...c });
  }
  return files;
}

/** Unified diff a→b, capped like the Changes view. */
export async function diffTrees(
  repo: string,
  a: string,
  b: string,
): Promise<ForkDiff> {
  const out = await run(repo, [
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--binary',
    a,
    b,
  ]);
  const c = capDiff(out);
  return { text: c.diff, truncated: c.truncated === true };
}

/** Repo-relative paths that differ between two trees. */
export async function changedPaths(
  repo: string,
  from: string,
  to: string,
): Promise<string[]> {
  const out = await run(repo, [
    'diff',
    '--name-only',
    '-z',
    '--no-renames',
    '--no-ext-diff',
    from,
    to,
  ]);
  return out.split('\0').filter(Boolean);
}

/**
 * Files on disk in a worktree that its snapshot `tree` leaves out though git does
 * not ignore them, or that were added by force: large untracked files, and files
 * in the index only.
 */
async function looseFiles(dir: string, tree: string): Promise<string[]> {
  const [large, held, index] = await Promise.all([
    largeUntracked(dir),
    treeEntries(dir, tree),
    run(dir, ['ls-files', '-z']),
  ]);
  const out = new Set(large);
  for (const rel of index.split('\0')) {
    if (rel === '' || held.has(rel)) continue;
    try {
      if (!lstatSync(join(dir, rel)).isDirectory()) out.add(rel);
    } catch {
      // Deleted on disk.
    }
  }
  return [...out].sort();
}

/** Every file of a worktree that `tree` does not hold: loose files and nested repos. */
export async function unsavedIn(dir: string, tree: string): Promise<string[]> {
  const out = await looseFiles(dir, tree);
  for (const [rel, entry] of await treeEntries(dir, tree)) {
    if (!entry.startsWith(GITLINK)) continue;
    try {
      // A submodule nobody checked out is an empty folder.
      if (readdirSync(join(dir, rel)).length > 0) out.push(rel);
    } catch {
      // Not on disk.
    }
  }
  return out;
}

/** Entries compared inside a folder both sides have, before giving up on it. */
const WALK_MAX = 2000;
export const IGNORED_SHOWN = 5;

/**
 * Files git ignores in the worktree that main does not have (or has different):
 * Keep does not copy them, so they go with the folder. Whole ignored folders are
 * one entry.
 */
export async function ignoredOnlyIn(
  dir: string,
  main: string,
): Promise<{ paths: string[]; total: number }> {
  const out = await run(dir, [
    'status',
    '--porcelain',
    '-z',
    '--untracked-files=normal',
    '--ignored',
  ]);
  let budget = WALK_MAX;
  const missing = (rel: string): boolean => {
    if (budget-- <= 0) return false;
    let own;
    try {
      own = lstatSync(join(dir, rel));
    } catch {
      return false;
    }
    try {
      const there = lstatSync(join(main, rel));
      if (own.isDirectory())
        return (
          !there.isDirectory() ||
          readdirSync(join(dir, rel)).some((n) => missing(join(rel, n)))
        );
      if (!own.isFile()) return false;
      return !there.isFile() || !sameContent(join(dir, rel), join(main, rel));
    } catch {
      return true;
    }
  };
  const all: string[] = [];
  for (const rec of out.split('\0')) {
    if (!rec.startsWith('!! ')) continue;
    budget = WALK_MAX;
    if (missing(rec.slice(3))) all.push(rec.slice(3));
  }
  return { paths: all.slice(0, IGNORED_SHOWN), total: all.length };
}

/** Byte for byte, read in pieces: these files can be large. */
function sameContent(a: string, b: string): boolean {
  if (statSync(a).size !== statSync(b).size) return false;
  const fa = openSync(a, 'r');
  try {
    const fb = openSync(b, 'r');
    try {
      const ba = Buffer.alloc(1024 * 1024);
      const bb = Buffer.alloc(1024 * 1024);
      for (;;) {
        const n = readSync(fa, ba);
        if (readSync(fb, bb) !== n) return false;
        if (n === 0) return true;
        if (ba.compare(bb, 0, n, 0, n) !== 0) return false;
      }
    } finally {
      closeSync(fb);
    }
  } finally {
    closeSync(fa);
  }
}

export interface KeepPlan {
  /** Changed on either side since the base: taken from the kept side's snapshot. */
  paths: string[];
  /** The kept side's files no snapshot holds: copied from its folder. */
  loose: string[];
}

/** What Keep writes or deletes; Compare counts it with the same function. */
export async function keepPlan(o: {
  repo: string;
  base: string;
  keepTree: string;
  otherTree: string;
  /** The kept side's worktree, when it has one. */
  keepDir?: string;
}): Promise<KeepPlan> {
  const [a, b, loose] = await Promise.all([
    changedPaths(o.repo, o.base, o.keepTree),
    changedPaths(o.repo, o.base, o.otherTree),
    o.keepDir !== undefined ? looseFiles(o.keepDir, o.keepTree) : [],
  ]);
  const own = new Set(loose);
  return {
    paths: [...new Set([...a, ...b])].filter((p) => !own.has(p)).sort(),
    loose,
  };
}

/** Copy one loose file into main through a temp file; the reason when it cannot go there. */
async function copyLoose(
  from: string,
  top: string,
  rel: string,
  unsaved: Set<string>,
): Promise<SkipReason | null> {
  const src = join(from, rel);
  const dest = join(top, rel);
  const st = lstatSync(src);
  if (!st.isFile()) return 'symlink-in-path';
  const blocker = parentBlocker(top, rel, new Set<string>());
  if (blocker !== null) return blocker;
  let there;
  try {
    there = lstatSync(dest);
  } catch {
    there = null;
  }
  if (there?.isDirectory() === true) return 'directory-in-the-way';
  if (there?.isFile() === true && sameContent(src, dest)) return null;
  // The main folder's own file is in no snapshot either: never write over it.
  if (unsaved.has(rel)) return 'file-in-the-way';
  mkdirSync(dirname(dest), { recursive: true });
  const part = join(
    dirname(dest),
    `.ugly-code-${randomBytes(6).toString('hex')}.tmp`,
  );
  try {
    await copyFile(src, part, constants.COPYFILE_FICLONE);
    if (lstatSync(part).size !== st.size)
      throw new Error(`${rel} changed while it was copied`);
    renameSync(part, dest);
  } finally {
    rmSync(part, { force: true });
  }
  return null;
}

/**
 * Make mainDir hold the kept side's version of every path either side changed
 * since base. mainDir is first saved as a recovery point of `sessionId`, so
 * "Restore what Undo replaced" in that session puts it back. A file of mainDir
 * that the recovery point cannot hold is never replaced; it is reported skipped.
 */
export async function keepSide(o: {
  repo: string;
  base: string;
  keepTree: string;
  otherTree: string;
  mainDir: string;
  sessionId: string;
  keepDir?: string;
}): Promise<ForkKeepResult> {
  let recoveryRef: string | null = null;
  try {
    const top = await topLevel(o.mainDir);
    const { paths, loose } = await keepPlan(o);
    const all = [...paths, ...loose].sort();
    recoveryRef = await recordRecovery(top, o.sessionId, {
      kind: 'restore',
      paths: all,
      at: Date.now(),
    });
    const unsaved = await unsavedPaths(top, recoveryRef, loose);
    const r = await applyFromSource(top, o.keepTree, paths, recoveryRef);
    const written = [...r.restored];
    const skipped = [...r.skipped];
    for (const rel of loose) {
      const why = await copyLoose(o.keepDir ?? top, top, rel, unsaved);
      if (why === null) written.push(rel);
      else skipped.push({ path: rel, reason: why });
    }
    return { ok: true, recoveryRef, written, deleted: r.deleted, skipped };
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      error:
        recoveryRef === null
          ? `Keep failed: ${why}`
          : `Keep stopped partway (${why}). Your files from before it are saved in ${recoveryRef}; use "Restore what Undo replaced" in the session menu to put them back.`,
    };
  }
}
