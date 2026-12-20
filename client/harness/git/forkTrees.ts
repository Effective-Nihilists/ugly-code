/**
 * Git side of forks: detached worktrees outside the repo, working trees as
 * tree objects, compare stats and Keep. Nothing here touches the main repo's
 * index, HEAD, branches or `git status`. Design:
 * docs/superpowers/specs/2026-12-20-harness-ui-forks-design.md
 */
import { copyFileSync, existsSync, mkdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type {
  ForkDiff,
  ForkFile,
  ForkKeepResult,
  ForkSide,
} from '../../../shared/harness/forks';
import { git } from '../../studio/agent/finish/gitExec';
import { capDiff } from './changesQueries';
import {
  applyFromSource,
  commitTree,
  recordRecovery,
  refExists,
  topLevel,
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

async function changedPaths(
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
 * Make mainDir hold keepTree's version of every path either side changed
 * since base. mainDir is first saved as a recovery point of `sessionId`, so
 * "Restore what Undo replaced" in that session puts it back.
 */
export async function keepSide(o: {
  repo: string;
  base: string;
  keepTree: string;
  otherTree: string;
  mainDir: string;
  sessionId: string;
}): Promise<ForkKeepResult> {
  let recoveryRef: string | null = null;
  try {
    const top = await topLevel(o.mainDir);
    const [a, b] = await Promise.all([
      changedPaths(o.repo, o.base, o.keepTree),
      changedPaths(o.repo, o.base, o.otherTree),
    ]);
    const paths = [...new Set([...a, ...b])].sort();
    recoveryRef = await recordRecovery(top, o.sessionId, {
      kind: 'restore',
      paths,
      at: Date.now(),
    });
    const r = await applyFromSource(top, o.keepTree, paths);
    return {
      ok: true,
      recoveryRef,
      written: r.restored,
      deleted: r.deleted,
      skipped: r.skipped,
    };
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
