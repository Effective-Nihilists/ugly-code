/**
 * Git side of forks: detached worktrees outside the repo, working trees as
 * tree objects, compare stats and Keep. Nothing here touches the main repo's
 * index, HEAD, branches or `git status`. Design:
 * docs/superpowers/specs/2026-12-20-harness-ui-forks-design.md
 */
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type {
  ForkDiff,
  ForkFile,
  ForkKeepResult,
  ForkSide,
} from '../../../shared/harness/forks';
import { git } from '../../studio/agent/finish/gitExec';
import { capDiff } from './changesQueries';
import { NotPutBackError, applyKept, sameContent } from './keepApply';
import {
  GITLINK,
  commitTree,
  largeUntracked,
  recordRecovery,
  refExists,
  setAsideRecovery,
  topLevel,
  treeEntries,
  turnEndRef,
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
/** Paths an error names. */
const NAMED = 5;

/**
 * Files git ignores in the worktree that main does not have (or has different):
 * Keep does not copy them, so they go with the folder. Whole ignored folders are
 * one entry. A folder too big to compare, or anything that cannot be read, counts as
 * different: naming too much is safe, leaving a file out is not.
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
    if (budget-- <= 0) return true;
    let own;
    try {
      own = lstatSync(join(dir, rel));
    } catch {
      return true;
    }
    try {
      const there = lstatSync(join(main, rel));
      if (own.isDirectory())
        return (
          !there.isDirectory() ||
          readdirSync(join(dir, rel)).some((n) => missing(join(rel, n)))
        );
      if (own.isSymbolicLink())
        return (
          !there.isSymbolicLink() ||
          readlinkSync(join(dir, rel)) !== readlinkSync(join(main, rel))
        );
      return (
        !own.isFile() ||
        !there.isFile() ||
        !sameContent(join(dir, rel), join(main, rel))
      );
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

/**
 * Make mainDir hold the kept side's version of every path either side changed
 * since base, or change nothing. mainDir is first saved as a recovery point of
 * `sessionId`, so "Restore what Undo replaced" in that session puts it back. A file
 * of mainDir that the recovery point cannot hold is never replaced; it is reported
 * skipped. After a failure the point is not in that menu: the session still works in
 * its own folder, and restoring there would replace its version with mainDir's.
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
    recoveryRef = await recordRecovery(top, o.sessionId, {
      kind: 'restore',
      paths: [...paths, ...loose].sort(),
      at: Date.now(),
    });
    const r = await applyKept({
      top,
      source: o.keepTree,
      paths,
      from: o.keepDir ?? top,
      loose,
      saved: recoveryRef,
    });
    return { ok: true, recoveryRef, ...r };
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    const partly = e instanceof NotPutBackError;
    if (recoveryRef !== null)
      recoveryRef = await setAsideRecovery(o.mainDir, recoveryRef, {
        keep: partly,
      });
    if (!partly)
      return {
        ok: false,
        error: `Keep failed. Nothing was changed. Reason: ${why}`,
      };
    const more = e.paths.length - NAMED;
    return {
      ok: false,
      error: `Keep failed (${why}), and these files in ${o.mainDir} could not be put back: ${e.paths.slice(0, NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''}. How they were is saved in ${recoveryRef ?? ''} and in ${e.aside}.`,
    };
  }
}
