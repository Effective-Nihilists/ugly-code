/**
 * Per-turn hidden git snapshots. Before each user prompt the working tree is
 * recorded as a commit under refs/ugly-code/<sessionId>/turn-<n>. Snapshots are
 * built with a temporary index, so the user's real index, HEAD, branches and
 * `git status` are never touched.
 */
import { randomBytes } from 'node:crypto';
import { rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { git, gitEnv } from '../../studio/agent/finish/gitExec';

const IDENTITY: Record<string, string> = {
  GIT_AUTHOR_NAME: 'ugly-code',
  GIT_AUTHOR_EMAIL: 'ugly-code@localhost',
  GIT_COMMITTER_NAME: 'ugly-code',
  GIT_COMMITTER_EMAIL: 'ugly-code@localhost',
};

export type DiffScope =
  | { kind: 'lastTurn' }
  | { kind: 'turn'; turn: number }
  | { kind: 'session' }
  | { kind: 'uncommitted' }
  | { kind: 'commit'; sha: string };

export function turnRef(sessionId: string, turn: number): string {
  return `refs/ugly-code/${sessionId}/turn-${turn}`;
}

async function isGitRepo(repo: string): Promise<boolean> {
  return (await git(repo, ['rev-parse', '--git-dir'])).code === 0;
}

async function hasHead(repo: string): Promise<boolean> {
  return (
    (await git(repo, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])).code ===
    0
  );
}

async function emptyTree(repo: string): Promise<string> {
  const r = await git(repo, ['hash-object', '-t', 'tree', '/dev/null']).catch(
    () => null,
  );
  if (r?.code === 0 && r.stdout.trim()) return r.stdout.trim();
  // Well-known SHA-1 empty tree.
  return '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
}

async function run(
  repo: string,
  args: string[],
  env: Record<string, string>,
): Promise<string> {
  const r = await gitEnv(repo, args, env);
  if (r.code !== 0) {
    throw new Error(
      `git ${args.join(' ')} failed (${r.code}): ${r.stderr.trim()}`,
    );
  }
  return r.stdout;
}

/** Run `fn` with a temp index file path; always deletes it afterwards. */
async function withTempIndex<T>(
  fn: (indexEnv: Record<string, string>) => Promise<T>,
): Promise<T> {
  const file = join(
    tmpdir(),
    `ugly-code-index-${randomBytes(8).toString('hex')}`,
  );
  try {
    return await fn({ GIT_INDEX_FILE: file });
  } finally {
    rmSync(file, { force: true });
    rmSync(`${file}.lock`, { force: true });
  }
}

/** Tree SHA of HEAD + the whole non-ignored working tree, via a temp index. */
async function workingTreeSha(repo: string): Promise<string> {
  return withTempIndex(async (env) => {
    if (await hasHead(repo)) await run(repo, ['read-tree', 'HEAD'], env);
    await run(repo, ['add', '-A', '--', ':/'], env);
    return (await run(repo, ['write-tree'], env)).trim();
  });
}

async function commitTreeToRef(
  repo: string,
  tree: string,
  message: string,
  ref: string,
): Promise<string> {
  const args = ['commit-tree', tree, '-m', message];
  if (await hasHead(repo)) args.splice(2, 0, '-p', 'HEAD');
  const commit = (await run(repo, args, IDENTITY)).trim();
  await run(repo, ['update-ref', ref, commit], {});
  return commit;
}

export async function takeTurnSnapshot(
  repo: string,
  sessionId: string,
  turn: number,
): Promise<string | null> {
  if (!(await isGitRepo(repo))) return null;
  const tree = await workingTreeSha(repo);
  return commitTreeToRef(
    repo,
    tree,
    `ugly-code turn ${turn}`,
    turnRef(sessionId, turn),
  );
}

export async function listTurnSnapshots(
  repo: string,
  sessionId: string,
): Promise<number[]> {
  if (!(await isGitRepo(repo))) return [];
  const prefix = `refs/ugly-code/${sessionId}/`;
  const r = await git(repo, ['for-each-ref', '--format=%(refname)', prefix]);
  if (r.code !== 0) return [];
  const turns: number[] = [];
  for (const line of r.stdout.split('\n')) {
    const m = /^turn-(\d+)$/.exec(line.slice(prefix.length));
    if (line.startsWith(prefix) && m?.[1]) turns.push(Number(m[1]));
  }
  return turns.sort((a, b) => a - b);
}

async function diffBetween(
  repo: string,
  from: string,
  to: string,
): Promise<string> {
  return run(
    repo,
    ['diff', '--no-color', '--no-ext-diff', '--binary', from, to],
    {},
  );
}

export async function diffForScope(
  repo: string,
  sessionId: string,
  scope: DiffScope,
): Promise<string | null> {
  if (!(await isGitRepo(repo))) return null;
  switch (scope.kind) {
    case 'commit': {
      if (!/^[0-9a-f]{4,64}$/i.test(scope.sha)) return null;
      const hasParent =
        (await git(repo, ['rev-parse', '--verify', '-q', `${scope.sha}^`]))
          .code === 0;
      const from = hasParent ? `${scope.sha}^` : await emptyTree(repo);
      return diffBetween(repo, from, scope.sha);
    }
    case 'uncommitted': {
      const from = (await hasHead(repo)) ? 'HEAD' : await emptyTree(repo);
      return diffBetween(repo, from, await workingTreeSha(repo));
    }
    case 'session':
    case 'lastTurn':
    case 'turn': {
      const turns = await listTurnSnapshots(repo, sessionId);
      if (turns.length === 0) return '';
      let start: number;
      let end: number | null = null;
      if (scope.kind === 'session') start = turns[0];
      else if (scope.kind === 'lastTurn') start = turns[turns.length - 1];
      else {
        start = scope.turn;
        if (!turns.includes(start)) return '';
        end = turns.find((t) => t > start) ?? null;
      }
      const to =
        end === null ? await workingTreeSha(repo) : turnRef(sessionId, end);
      return diffBetween(repo, turnRef(sessionId, start), to);
    }
  }
}

/**
 * Restore tracked and untracked non-ignored files to the turn-n snapshot and
 * delete non-ignored files that did not exist in it. Ignored files, the real
 * index, HEAD and refs/heads are never touched.
 */
export async function restoreTurn(
  repo: string,
  sessionId: string,
  turn: number,
): Promise<void> {
  if (!(await isGitRepo(repo)))
    throw new Error(`Cannot restore turn ${turn}: ${repo} is not a git repo`);
  const ref = turnRef(sessionId, turn);
  const verify = await git(repo, [
    'rev-parse',
    '--verify',
    '-q',
    `${ref}^{commit}`,
  ]);
  if (verify.code !== 0)
    throw new Error(`No snapshot for turn ${turn} of session ${sessionId}`);
  const top = (await run(repo, ['rev-parse', '--show-toplevel'], {})).trim();
  const nowTree = await workingTreeSha(repo);

  // Files created after the snapshot: in the working tree, absent from the snapshot.
  const added = (
    await run(
      top,
      [
        'diff',
        '--name-only',
        '-z',
        '--no-renames',
        '--diff-filter=A',
        ref,
        nowTree,
      ],
      {},
    )
  )
    .split('\0')
    .filter(Boolean);

  // Recovery point: the working tree as it is right before the undo.
  await commitTreeToRef(
    repo,
    nowTree,
    `ugly-code pre-undo turn ${turn}`,
    `refs/ugly-code/${sessionId}/pre-undo-${turn}`,
  );

  // Delete first, so a path that is a file now but a directory in the snapshot
  // (or the reverse) is cleared before checkout-index recreates it.
  for (const rel of added) {
    const abs = join(top, rel);
    try {
      rmSync(abs, { force: true, recursive: true });
    } catch (e) {
      // A parent is a file now (ENOTDIR): the entry is already gone.
      if ((e as NodeJS.ErrnoException).code !== 'ENOTDIR') throw e;
      continue;
    }
    // Prune parents the removal emptied; rmdir fails on non-empty dirs, and
    // checkout-index recreates any directory the snapshot needs.
    let dir = dirname(abs);
    while (dir !== top && dir.startsWith(top + sep)) {
      try {
        rmdirSync(dir);
      } catch {
        break;
      }
      dir = dirname(dir);
    }
  }

  await withTempIndex(async (env) => {
    await run(top, ['read-tree', ref], env);
    await run(top, ['checkout-index', '-a', '-f'], env);
  });
}
