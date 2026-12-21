/**
 * Per-turn hidden git snapshots. Before each user prompt the working tree is
 * recorded as a commit under refs/ugly-code/<sessionId>/turn-<n>, and when the
 * turn ends again under turn-<n>-end. Snapshots are built with a temporary
 * index, so the user's real index, HEAD, branches and `git status` are never
 * touched. Refs are created, never overwritten.
 *
 * Undo restores only the paths the turn changed (turn-n to turn-n-end) and
 * first records the working tree under refs/ugly-code/<sessionId>/recovery-<ts>,
 * so "Restore what Undo replaced" can put those paths back.
 */
import { randomBytes } from 'node:crypto';
import {
  lstatSync,
  readdirSync,
  realpathSync,
  rmSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { z } from 'zod';
import type { SkipReason, SkippedPath } from '../../../shared/harness/types';
import { git, gitEnv } from '../../studio/agent/finish/gitExec';

const IDENTITY: Record<string, string> = {
  GIT_AUTHOR_NAME: 'ugly-code',
  GIT_AUTHOR_EMAIL: 'ugly-code@localhost',
  GIT_COMMITTER_NAME: 'ugly-code',
  GIT_COMMITTER_EMAIL: 'ugly-code@localhost',
};

/** A snapshot gives up after this long; the turn is then sent without one (not undoable). */
export const SNAPSHOT_TIMEOUT_MS = 20_000;
/** Untracked files bigger than this are left out of snapshots. */
export const MAX_UNTRACKED_BYTES = 50 * 1024 * 1024;
export const GITLINK = '160000';
const ARG_CHUNK = 200;

export type DiffScope =
  | { kind: 'lastTurn' }
  | { kind: 'turn'; turn: number }
  | { kind: 'session' }
  | { kind: 'uncommitted' }
  /** Uncommitted changes to just these files: the ones the session wrote (absolute). */
  | { kind: 'written'; paths: string[] }
  | { kind: 'commit'; sha: string };

export interface SnapshotOptions {
  timeoutMs?: number;
  maxUntrackedBytes?: number;
}

export function turnRef(sessionId: string, turn: number): string {
  return `refs/ugly-code/${sessionId}/turn-${turn}`;
}

export function turnEndRef(sessionId: string, turn: number): string {
  return `refs/ugly-code/${sessionId}/turn-${turn}-end`;
}

function sessionPrefix(sessionId: string): string {
  return `refs/ugly-code/${sessionId}/`;
}

/** Thrown when a snapshot ref already exists: refs are never overwritten. */
export class RefExistsError extends Error {
  constructor(readonly ref: string) {
    super(`${ref} already exists`);
  }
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

export async function refExists(repo: string, ref: string): Promise<boolean> {
  return (
    (await git(repo, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]))
      .code === 0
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

export async function topLevel(repo: string): Promise<string> {
  return (await run(repo, ['rev-parse', '--show-toplevel'], {})).trim();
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

/** Untracked, non-ignored files over `max` bytes (repo-root relative): no snapshot holds them. */
export async function largeUntracked(
  top: string,
  max: number = MAX_UNTRACKED_BYTES,
): Promise<string[]> {
  const out = await run(
    top,
    ['ls-files', '-o', '--exclude-standard', '-z'],
    {},
  );
  const big: string[] = [];
  for (const rel of out.split('\0').filter(Boolean)) {
    try {
      const st = await lstat(join(top, rel));
      if (st.isFile() && st.size > max) big.push(rel);
    } catch {
      // Gone since the listing: nothing to skip.
    }
  }
  return big;
}

/** Tree SHA of HEAD + the whole non-ignored working tree, via a temp index. */
export async function workingTreeSha(
  repo: string,
  maxUntrackedBytes: number = MAX_UNTRACKED_BYTES,
): Promise<string> {
  const top = await topLevel(repo);
  const skip = await largeUntracked(top, maxUntrackedBytes);
  const excludes = skip.map((p) => `:(top,exclude,literal)${p}`);
  return withTempIndex(async (env) => {
    if (await hasHead(top)) await run(top, ['read-tree', 'HEAD'], env);
    await run(top, ['add', '-A', '--', ':/', ...excludes], env);
    return (await run(top, ['write-tree'], env)).trim();
  });
}

export async function commitTree(
  repo: string,
  tree: string,
  message: string,
): Promise<string> {
  const args = ['commit-tree', tree, '-m', message];
  if (await hasHead(repo)) args.splice(2, 0, '-p', 'HEAD');
  return (await run(repo, args, IDENTITY)).trim();
}

/** Create `ref` at `commit`; fails (RefExistsError) if the ref already exists. */
async function createRef(
  repo: string,
  ref: string,
  commit: string,
): Promise<void> {
  // An empty old value makes git refuse when the ref already exists.
  const r = await gitEnv(repo, ['update-ref', ref, commit, ''], {});
  if (r.code === 0) return;
  if (await refExists(repo, ref)) throw new RefExistsError(ref);
  throw new Error(
    `git update-ref ${ref} failed (${r.code}): ${r.stderr.trim()}`,
  );
}

/**
 * Record the working tree under turn-<n>. Returns null outside a git repo or
 * when the snapshot took longer than `timeoutMs` (then no ref is written, even
 * if git finishes later). Throws RefExistsError if turn-<n> already exists.
 */
export async function takeTurnSnapshot(
  repo: string,
  sessionId: string,
  turn: number,
  opts: SnapshotOptions = {},
): Promise<string | null> {
  if (!(await isGitRepo(repo))) return null;
  const ctl = { timedOut: false };
  const work = (async (): Promise<string | null> => {
    const tree = await workingTreeSha(repo, opts.maxUntrackedBytes);
    const commit = await commitTree(repo, tree, `ugly-code turn ${turn}`);
    if (ctl.timedOut) return null;
    await createRef(repo, turnRef(sessionId, turn), commit);
    return commit;
  })();
  const ms = opts.timeoutMs ?? SNAPSHOT_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((res) => {
    timer = setTimeout(() => {
      res('timeout');
    }, ms);
  });
  try {
    const r = await Promise.race([work, timeout]);
    if (r === 'timeout') {
      ctl.timedOut = true;
      work.catch(() => undefined);
      console.warn(
        `ugly-code: snapshot for turn ${turn} took over ${ms} ms; sent without one`,
      );
      return null;
    }
    return r;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Record the working tree under turn-<n>-end and return the absolute paths the
 * turn changed (turn-n to turn-n-end). Null when there is no turn-n snapshot or
 * this is not a git repo.
 */
export async function takeTurnEndSnapshot(
  repo: string,
  sessionId: string,
  turn: number,
): Promise<string[] | null> {
  if (!(await isGitRepo(repo))) return null;
  const start = turnRef(sessionId, turn);
  if (!(await refExists(repo, start))) return null;
  const end = turnEndRef(sessionId, turn);
  if (!(await refExists(repo, end))) {
    const tree = await workingTreeSha(repo);
    await createRef(
      repo,
      end,
      await commitTree(repo, tree, `ugly-code turn ${turn} end`),
    );
  }
  return turnChangedPaths(repo, sessionId, turn);
}

export async function listTurnSnapshots(
  repo: string,
  sessionId: string,
): Promise<number[]> {
  if (!(await isGitRepo(repo))) return [];
  const prefix = sessionPrefix(sessionId);
  const r = await git(repo, ['for-each-ref', '--format=%(refname)', prefix]);
  if (r.code !== 0) return [];
  const turns: number[] = [];
  for (const line of r.stdout.split('\n')) {
    const m = /^turn-(\d+)$/.exec(line.slice(prefix.length));
    if (line.startsWith(prefix) && m?.[1]) turns.push(Number(m[1]));
  }
  return turns.sort((a, b) => a - b);
}

/** Turns that have a turn-<n>-end ref, with the absolute paths each changed. */
export async function listTurnEnds(
  repo: string,
  sessionId: string,
): Promise<{ turn: number; paths: string[] }[]> {
  if (!(await isGitRepo(repo))) return [];
  const prefix = sessionPrefix(sessionId);
  const r = await git(repo, ['for-each-ref', '--format=%(refname)', prefix]);
  if (r.code !== 0) return [];
  const turns: number[] = [];
  for (const line of r.stdout.split('\n')) {
    const m = /^turn-(\d+)-end$/.exec(line.slice(prefix.length));
    if (line.startsWith(prefix) && m?.[1]) turns.push(Number(m[1]));
  }
  turns.sort((a, b) => a - b);
  const out: { turn: number; paths: string[] }[] = [];
  for (const turn of turns)
    out.push({
      turn,
      paths: (await turnChangedPaths(repo, sessionId, turn)) ?? [],
    });
  return out;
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

/**
 * Where turn n ends: its turn-n-end snapshot, else the next turn's start, else
 * the working tree (a turn still running, or one whose end was never recorded).
 */
async function turnEndPoint(
  repo: string,
  sessionId: string,
  turn: number,
): Promise<string> {
  const end = turnEndRef(sessionId, turn);
  if (await refExists(repo, end)) return end;
  const turns = await listTurnSnapshots(repo, sessionId);
  const next = turns.find((t) => t > turn);
  return next === undefined ? workingTreeSha(repo) : turnRef(sessionId, next);
}

/** The session's work a 'written' diff needs (index/sessionWork.ts finds it). */
export interface WrittenWork {
  repos: {
    home: string;
    committed: Map<string, { first: string; last: string }>;
  }[];
  uncommitted: Map<string, Set<string>>;
}

/**
 * The session's changes to `paths` in this repo, committed or not: a committed file
 * from before its first commit to its last one (to the working tree when the session
 * changed it again since), the rest from HEAD to the working tree.
 */
export async function writtenDiff(
  repo: string,
  paths: string[],
  work: WrittenWork,
): Promise<{ diff: string; committed: string[] } | null> {
  if (!(await isGitRepo(repo))) return null;
  const top = await topLevel(repo);
  const spans = work.repos.find((r) => r.home === top)?.committed;
  const dirty = work.uncommitted.get(top);
  const groups = new Map<
    string,
    { from: string; to: string; rels: string[] }
  >();
  const committed: string[] = [];
  const WORKING = '';
  for (const rel of repoRelative(top, paths)) {
    const span = spans?.get(rel);
    const again = dirty?.has(rel) === true;
    const from = span === undefined ? WORKING : span.first;
    const to = span === undefined || again ? WORKING : span.last;
    if (to !== WORKING) committed.push(rel);
    const g = groups.get(`${from} ${to}`) ?? { from, to, rels: [] };
    g.rels.push(rel);
    groups.set(`${from} ${to}`, g);
  }
  let working: string | null = null;
  const files: string[] = [];
  for (const g of groups.values()) {
    const before = g.from === WORKING ? 'HEAD' : `${g.from}^`;
    const known = await refExists(top, before);
    if (g.to === WORKING) working ??= await workingTreeSha(top);
    for (let i = 0; i < g.rels.length; i += ARG_CHUNK) {
      const out = await run(
        top,
        [
          '-c',
          'core.quotePath=false',
          'diff',
          '--no-color',
          '--no-ext-diff',
          known ? before : await emptyTree(top),
          g.to === WORKING ? (working ?? 'HEAD') : g.to,
          '--',
          ...g.rels.slice(i, i + ARG_CHUNK).map((r) => `:(top,literal)${r}`),
        ],
        {},
      );
      files.push(...out.split(/^(?=diff --git )/m).filter((f) => f !== ''));
    }
  }
  // One list by path, whichever commits each file came from.
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { diff: files.join(''), committed };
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
    case 'written': {
      const rels = repoRelative(await topLevel(repo), scope.paths);
      if (rels.length === 0) return '';
      const from = (await hasHead(repo)) ? 'HEAD' : await emptyTree(repo);
      return run(
        repo,
        [
          'diff',
          '--no-color',
          '--no-ext-diff',
          '--binary',
          from,
          await workingTreeSha(repo),
          '--',
          ...rels.map((r) => `:(top,literal)${r}`),
        ],
        {},
      );
    }
    case 'session': {
      const turns = await listTurnSnapshots(repo, sessionId);
      if (turns.length === 0) return '';
      return diffBetween(
        repo,
        turnRef(sessionId, turns[0]),
        await workingTreeSha(repo),
      );
    }
    case 'lastTurn':
    case 'turn': {
      const turns = await listTurnSnapshots(repo, sessionId);
      if (turns.length === 0) return '';
      const start =
        scope.kind === 'lastTurn' ? turns[turns.length - 1] : scope.turn;
      if (!turns.includes(start)) return '';
      return diffBetween(
        repo,
        turnRef(sessionId, start),
        await turnEndPoint(repo, sessionId, start),
      );
    }
  }
}

/** The real path of `p`, or of its nearest existing folder (a deleted file). */
function realOrParent(p: string): string | null {
  let tail = '';
  let cur = p;
  for (;;) {
    try {
      return realpathSync(cur) + tail;
    } catch {
      const up = dirname(cur);
      if (up === cur) return null;
      tail = `${sep}${cur.slice(up.length).replace(/^[\\/]+/, '')}${tail}`;
      cur = up;
    }
  }
}

/**
 * The paths inside `top`, relative to it. A path is matched as given and through
 * symlinks (/tmp vs /private/tmp), since git reports the real top folder.
 */
function repoRelative(top: string, paths: string[]): string[] {
  const out = new Set<string>();
  const prefix = top.endsWith(sep) ? top : `${top}${sep}`;
  for (const p of paths) {
    for (const cand of [p, realOrParent(p)]) {
      if (cand?.startsWith(prefix) === true) {
        out.add(cand.slice(prefix.length));
        break;
      }
    }
  }
  return [...out];
}

interface RawEntry {
  path: string;
  oldMode: string;
  newMode: string;
  status: string;
}

/** `git diff --raw -z --no-renames` between two tree-ish, repo-root relative. */
async function rawDiff(
  top: string,
  from: string,
  to: string,
): Promise<RawEntry[]> {
  const out = await run(
    top,
    ['diff', '--raw', '-z', '--no-renames', '--no-ext-diff', from, to],
    {},
  );
  const parts = out.split('\0');
  const entries: RawEntry[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = parts[i];
    const path = parts[i + 1];
    if (!meta.startsWith(':') || !path) continue;
    const [oldMode, newMode, , , status] = meta.slice(1).split(' ');
    entries.push({ path, oldMode, newMode, status });
  }
  return entries;
}

/** Repo-root relative paths a turn changed, plus the gitlinks (nested repos) it touched. */
async function turnEntries(
  top: string,
  sessionId: string,
  turn: number,
): Promise<{ paths: string[]; skipped: string[] }> {
  const to = await turnEndPoint(top, sessionId, turn);
  const paths: string[] = [];
  const skipped: string[] = [];
  for (const e of await rawDiff(top, turnRef(sessionId, turn), to)) {
    if (e.oldMode === GITLINK || e.newMode === GITLINK) skipped.push(e.path);
    else paths.push(e.path);
  }
  return { paths, skipped };
}

/** Absolute paths turn n changed (turn-n to its end point). */
export async function turnChangedPaths(
  repo: string,
  sessionId: string,
  turn: number,
): Promise<string[] | null> {
  if (!(await isGitRepo(repo))) return null;
  if (!(await refExists(repo, turnRef(sessionId, turn)))) return null;
  const top = await topLevel(repo);
  const { paths, skipped } = await turnEntries(top, sessionId, turn);
  return [...paths, ...skipped].map((p) => join(top, p));
}

async function assertTurn(
  repo: string,
  sessionId: string,
  turn: number,
): Promise<string> {
  if (!(await isGitRepo(repo)))
    throw new Error(`Cannot restore turn ${turn}: ${repo} is not a git repo`);
  const top = await topLevel(repo);
  if (!(await refExists(top, turnRef(sessionId, turn))))
    throw new Error(`No snapshot for turn ${turn} of session ${sessionId}`);
  return top;
}

export interface UndoPreviewFile {
  /** Repo-root relative. */
  path: string;
  action: 'restore' | 'delete';
  /** The file changed again after the turn ended (later turns or your own edits); undo replaces that too. */
  changedLater: boolean;
  /**
   * For a delete: true when the turn is known to have created the file. False
   * when it may have been there already (un-ignored by a .gitignore change) or
   * made later (the turn has no end snapshot).
   */
  byTurn: boolean;
}

export interface UndoPreview {
  turn: number;
  files: UndoPreviewFile[];
  /** Paths undo leaves alone, with why (nested repos, a folder where a file goes, ...). */
  skipped: SkippedPath[];
}

/** Blob (mode + sha) per path in a tree-ish. */
export async function treeEntries(
  top: string,
  treeish: string,
): Promise<Map<string, string>> {
  const out = await run(
    top,
    ['ls-tree', '-r', '-z', '--full-tree', treeish],
    {},
  );
  const m = new Map<string, string>();
  for (const rec of out.split('\0')) {
    const tab = rec.indexOf('\t');
    if (tab < 0) continue;
    const [mode, , sha] = rec.slice(0, tab).split(' ');
    m.set(rec.slice(tab + 1), `${mode} ${sha}`);
  }
  return m;
}

/**
 * Of `added` (repo-root relative, new in the turn), those that may have been
 * on disk, ignored, before it: the turn changed a .gitignore that governs
 * them. The root .gitignore is checked exactly against its turn-n content; a
 * changed nested .gitignore counts every added path below it.
 */
async function unIgnoredByTurn(
  top: string,
  start: Map<string, string>,
  changed: string[],
  added: string[],
): Promise<Set<string>> {
  const out = new Set<string>();
  if (added.length === 0) return out;
  for (const g of changed) {
    if (!g.endsWith('/.gitignore') || g === '.gitignore') continue;
    const dir = g.slice(0, -'.gitignore'.length);
    for (const p of added) if (p.startsWith(dir)) out.add(p);
  }
  if (!changed.includes('.gitignore') || !start.has('.gitignore')) return out;
  const before = await run(
    top,
    ['cat-file', 'blob', (start.get('.gitignore') ?? '').split(' ')[1]],
    {},
  );
  const file = join(
    tmpdir(),
    `ugly-code-ignore-${randomBytes(8).toString('hex')}`,
  );
  try {
    writeFileSync(file, before);
    for (let i = 0; i < added.length; i += ARG_CHUNK) {
      const r = await git(top, [
        '-c',
        `core.excludesFile=${file}`,
        '-c',
        'core.quotePath=false',
        'check-ignore',
        '--no-index',
        '--',
        ...added.slice(i, i + ARG_CHUNK),
      ]);
      // (-z needs --stdin, which this runner lacks; a quoted odd name just keeps the plain label.)
      for (const p of r.stdout.split('\n')) if (p) out.add(p);
    }
  } finally {
    rmSync(file, { force: true });
  }
  return out;
}

/** What "Undo this turn" would touch, without touching anything. */
export async function undoPreview(
  repo: string,
  sessionId: string,
  turn: number,
): Promise<UndoPreview> {
  const top = await assertTurn(repo, sessionId, turn);
  const { paths, skipped } = await turnEntries(top, sessionId, turn);
  const [start, end, now, hasEnd] = await Promise.all([
    treeEntries(top, turnRef(sessionId, turn)),
    turnEndPoint(top, sessionId, turn).then((e) => treeEntries(top, e)),
    workingTreeSha(top).then((t) => treeEntries(top, t)),
    refExists(top, turnEndRef(sessionId, turn)),
  ]);
  const plan = planApply(top, start, paths);
  // A file the turn's .gitignore change un-ignored may have been on disk before it.
  const unIgnored = await unIgnoredByTurn(top, start, paths, plan.remove);
  return {
    turn,
    skipped: [
      ...skipped.map((path) => ({ path, reason: 'nested-repo' as const })),
      ...plan.skipped,
    ],
    files: [...plan.restore, ...plan.remove].map((p) => {
      const action = start.has(p) ? ('restore' as const) : ('delete' as const);
      return {
        path: p,
        action,
        changedLater: end.get(p) !== now.get(p),
        byTurn: action === 'restore' || (hasEnd && !unIgnored.has(p)),
      };
    }),
  };
}

const RecoveryBody = z.object({
  kind: z.enum(['undo', 'restore']),
  turn: z.number().optional(),
  paths: z.array(z.string()),
  at: z.number(),
  /** A fork's own files, saved when Keep removed its folder. */
  fork: z.boolean().optional(),
});
export type RecoveryInfo = z.infer<typeof RecoveryBody> & { ref: string };

/**
 * Save the working tree (or `tree`, already taken from it) as a recovery commit
 * under recovery-<ts>; never overwrites.
 */
export async function recordRecovery(
  top: string,
  sessionId: string,
  body: z.infer<typeof RecoveryBody>,
  savedTree?: string,
): Promise<string> {
  const tree = savedTree ?? (await workingTreeSha(top));
  const subject =
    body.kind === 'undo'
      ? `ugly-code before undo of turn ${body.turn ?? '?'}`
      : 'ugly-code before restore';
  const commit = await commitTree(
    top,
    tree,
    `${subject}\n\n${JSON.stringify(body)}`,
  );
  for (let i = 0; ; i++) {
    const ref = `${sessionPrefix(sessionId)}recovery-${body.at}${i === 0 ? '' : `-${i}`}`;
    try {
      await createRef(top, ref, commit);
      return ref;
    } catch (e) {
      if (!(e instanceof RefExistsError) || i > 20) throw e;
    }
  }
}

/** Prune directories `rel`'s removal left empty, up to (not including) top. */
function pruneParents(top: string, abs: string): void {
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

/**
 * The first thing on disk that stops `rel` being touched safely: a symlink
 * among its parents or a parent outside the repo (so a delete or write would
 * land elsewhere), or a file standing where a parent folder goes and is not
 * itself being removed.
 */
export function parentBlocker(
  top: string,
  rel: string,
  removing: Set<string>,
): SkipReason | null {
  const parts = rel.split('/');
  let cur = top;
  for (let i = 0; i < parts.length - 1; i++) {
    cur = join(cur, parts[i]);
    let st;
    try {
      st = lstatSync(cur);
    } catch {
      return null; // missing: nothing further down exists either
    }
    if (st.isSymbolicLink()) return 'symlink-in-path';
    if (!st.isDirectory())
      return removing.has(parts.slice(0, i + 1).join('/'))
        ? null
        : 'file-in-the-way';
  }
  try {
    const realTop = realpathSync(top);
    const realParent = realpathSync(dirname(join(top, rel)));
    if (realParent !== realTop && !realParent.startsWith(realTop + sep))
      return 'symlink-in-path';
  } catch {
    // parent missing: nothing to escape through
  }
  return null;
}

/** True when directory `abs` holds anything besides paths in `removing` (early exit). */
function holdsOtherThan(
  top: string,
  abs: string,
  removing: Set<string>,
): boolean {
  let names: string[];
  try {
    names = readdirSync(abs);
  } catch {
    return false;
  }
  for (const name of names) {
    const child = join(abs, name);
    const rel = child
      .slice(top.length + 1)
      .split(sep)
      .join('/');
    if (removing.has(rel)) continue;
    let st;
    try {
      st = lstatSync(child);
    } catch {
      continue;
    }
    if (!st.isDirectory() || st.isSymbolicLink()) return true;
    if (holdsOtherThan(top, child, removing)) return true;
  }
  return false;
}

interface ApplyPlan {
  restore: string[];
  remove: string[];
  skipped: SkippedPath[];
}

/**
 * Sort paths into restore / remove / skipped against what is on disk now.
 * Nothing that is not a file or symlink the turn wrote is ever in `remove`,
 * and a restore never lands on a folder that holds anything (a nested
 * repository, ignored build output) other than the turn's own removals.
 */
export function planApply(
  top: string,
  src: Map<string, string>,
  paths: string[],
): ApplyPlan {
  const removing = new Set<string>();
  for (const rel of paths) {
    if (src.has(rel)) continue;
    try {
      if (!lstatSync(join(top, rel)).isDirectory()) removing.add(rel);
    } catch {
      // already gone
    }
  }
  const plan: ApplyPlan = { restore: [], remove: [], skipped: [] };
  const skip = (path: string, reason: SkipReason): void => {
    plan.skipped.push({ path, reason });
  };
  for (const rel of paths) {
    const entry = src.get(rel);
    if (entry?.startsWith(GITLINK) === true) {
      skip(rel, 'nested-repo');
      continue;
    }
    const blocker = parentBlocker(top, rel, removing);
    if (blocker !== null) {
      skip(rel, blocker);
      continue;
    }
    const abs = join(top, rel);
    let st;
    try {
      st = lstatSync(abs);
    } catch {
      st = null;
    }
    if (entry !== undefined) {
      if (st?.isDirectory() === true && holdsOtherThan(top, abs, removing))
        skip(rel, 'directory-in-the-way');
      else plan.restore.push(rel);
      continue;
    }
    if (st === null) continue; // already gone
    if (st.isDirectory()) skip(rel, 'directory-in-the-way');
    else plan.remove.push(rel);
  }
  return plan;
}

/** Write `paths` as the tree `source` has them into the folder `dest`, not into the repo's own. */
export async function checkoutTo(
  top: string,
  source: string,
  paths: string[],
  dest: string,
): Promise<void> {
  if (paths.length === 0) return;
  await withTempIndex(async (env) => {
    await run(top, ['read-tree', source], env);
    for (let i = 0; i < paths.length; i += ARG_CHUNK) {
      await run(
        top,
        [
          '--literal-pathspecs',
          'checkout-index',
          `--prefix=${dest}/`,
          '--',
          ...paths.slice(i, i + ARG_CHUNK),
        ],
        // Line endings and filters as `source` sets them, not the folder's files now.
        { ...env, GIT_ATTR_SOURCE: source },
      );
    }
  });
}

/**
 * Take a recovery point out of its session's menu: the session still works in its own
 * folder, where restoring the main folder's files would replace its own. `keep`
 * leaves it under another name, which is returned.
 */
export async function setAsideRecovery(
  top: string,
  ref: string,
  o: { keep: boolean },
): Promise<string> {
  let name = ref;
  if (o.keep) {
    const [session = '', point = ''] = ref.split('/').slice(-2);
    const to = `refs/ugly-code/keep-failed/${session}-${point}`;
    const r = await git(top, ['update-ref', to, ref]);
    if (r.code !== 0) return ref;
    name = to;
  }
  const gone = await git(top, ['update-ref', '-d', ref]);
  if (gone.code !== 0)
    console.error(`ugly-code: could not drop ${ref}: ${gone.stderr.trim()}`);
  return name;
}

/** Same name to a case- or normalization-insensitive disk. */
const foldName = (p: string): string => p.normalize('NFC').toLowerCase();

/**
 * Of `paths`, those with a file on disk that `saved` (a snapshot just taken of
 * this folder) does not hold: ignored files and untracked files too large for a
 * snapshot. Writing over or removing one would lose it for good.
 */
export async function unsavedPaths(
  top: string,
  saved: string,
  paths: string[],
): Promise<Set<string>> {
  const out = new Set<string>();
  if (paths.length === 0) return out;
  const [held, large] = await Promise.all([
    treeEntries(top, saved),
    largeUntracked(top).then((l) => new Set(l)),
  ]);
  let folded: Set<string> | undefined;
  for (const rel of paths) {
    if (held.has(rel) && !large.has(rel)) continue;
    const abs = join(top, rel);
    try {
      if (lstatSync(abs).isDirectory()) continue;
      // On a case-insensitive disk this can be a saved file under its other name.
      const exact = readdirSync(dirname(abs)).includes(basename(abs));
      folded ??= new Set([...held.keys()].map(foldName));
      if (!exact && folded.has(foldName(rel))) continue;
    } catch {
      continue; // nothing there
    }
    out.add(rel);
  }
  return out;
}

/**
 * Make each path match `source`: written from it when it is there, removed
 * when it is not. Only files and symlinks are ever removed, never through a
 * symlinked folder; a folder with anything in it (a nested repository,
 * ignored files, files added since) is left alone and reported, and so is a
 * file that `saved` (the recovery point just recorded) does not hold.
 */
export async function applyFromSource(
  top: string,
  source: string,
  paths: string[],
  saved: string,
): Promise<{ restored: string[]; deleted: string[]; skipped: SkippedPath[] }> {
  const src = await treeEntries(top, source);
  const plan = planApply(top, src, paths);
  const unsaved = await unsavedPaths(top, saved, [
    ...plan.restore,
    ...plan.remove,
  ]);
  plan.restore = plan.restore.filter((p) => !unsaved.has(p));
  plan.remove = plan.remove.filter((p) => !unsaved.has(p));
  for (const path of unsaved)
    plan.skipped.push({ path, reason: 'file-in-the-way' });
  const deleted: string[] = [];
  for (const rel of plan.remove) {
    const abs = join(top, rel);
    unlinkSync(abs);
    deleted.push(rel);
    pruneParents(top, abs);
  }
  // Re-check after the removals: only now-empty folders may give way to a file.
  const restore: string[] = [];
  for (const rel of plan.restore) {
    const abs = join(top, rel);
    const blocker = parentBlocker(top, rel, new Set<string>());
    let dirInWay = false;
    try {
      dirInWay = lstatSync(abs).isDirectory() && readdirSync(abs).length > 0;
    } catch {
      // missing: fine
    }
    if (blocker !== null) plan.skipped.push({ path: rel, reason: blocker });
    else if (dirInWay)
      plan.skipped.push({ path: rel, reason: 'directory-in-the-way' });
    else restore.push(rel);
  }
  if (restore.length > 0) {
    await withTempIndex(async (env) => {
      await run(top, ['read-tree', source], env);
      for (let i = 0; i < restore.length; i += ARG_CHUNK) {
        await run(
          top,
          [
            '--literal-pathspecs',
            'checkout-index',
            '-f',
            '--',
            ...restore.slice(i, i + ARG_CHUNK),
          ],
          env,
        );
      }
    });
  }
  return { restored: restore, deleted, skipped: plan.skipped };
}

export interface UndoResult {
  recoveryRef: string;
  restored: string[];
  deleted: string[];
  skipped: SkippedPath[];
}

function partway(e: unknown, recoveryRef: string): Error {
  const why = e instanceof Error ? e.message : String(e);
  return new Error(
    `Undo stopped partway (${why}). Your files from before it are saved in ${recoveryRef}; use "Restore what Undo replaced" in the session menu to put them back.`,
  );
}

/**
 * Undo turn n: put back only the paths that turn changed (turn-n to its end),
 * as they were in turn-n. Every other path, ignored files, the real index,
 * HEAD and refs/heads are left alone. The working tree is first saved under a
 * recovery ref, named in any error.
 */
export async function restoreTurn(
  repo: string,
  sessionId: string,
  turn: number,
  now: number = Date.now(),
): Promise<UndoResult> {
  const top = await assertTurn(repo, sessionId, turn);
  const { paths, skipped } = await turnEntries(top, sessionId, turn);
  const recoveryRef = await recordRecovery(top, sessionId, {
    kind: 'undo',
    turn,
    paths,
    at: now,
  });
  try {
    const r = await applyFromSource(
      top,
      turnRef(sessionId, turn),
      paths,
      recoveryRef,
    );
    return {
      recoveryRef,
      ...r,
      skipped: [
        ...skipped.map((path) => ({ path, reason: 'nested-repo' as const })),
        ...r.skipped,
      ],
    };
  } catch (e) {
    throw partway(e, recoveryRef);
  }
}

/** Recovery points of a session, newest first. */
export async function listRecoveries(
  repo: string,
  sessionId: string,
): Promise<RecoveryInfo[]> {
  if (!(await isGitRepo(repo))) return [];
  const prefix = `${sessionPrefix(sessionId)}recovery-`;
  // for-each-ref matches whole path components, so list the session and filter.
  const r = await git(repo, [
    'for-each-ref',
    '--format=%(refname)%00%(contents:body)%00',
    sessionPrefix(sessionId),
  ]);
  if (r.code !== 0) return [];
  const out: RecoveryInfo[] = [];
  const parts = r.stdout.split('\0');
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const ref = parts[i].trim();
    if (!ref.startsWith(prefix)) continue;
    let body: unknown;
    try {
      body = JSON.parse(parts[i + 1].trim());
    } catch {
      continue;
    }
    const b = RecoveryBody.safeParse(body);
    if (b.success) out.push({ ref, ...b.data });
  }
  return out.sort((a, b) => b.at - a.at);
}

/**
 * "Restore what Undo replaced": put the recovery's paths back as they were
 * when it was recorded. The current state of those paths is saved first, as
 * another recovery ref.
 */
export async function restoreRecovery(
  repo: string,
  sessionId: string,
  ref: string,
  now: number = Date.now(),
): Promise<UndoResult> {
  const found = (await listRecoveries(repo, sessionId)).find(
    (x) => x.ref === ref,
  );
  if (!found) throw new Error(`No recovery point ${ref} for this session`);
  const top = await topLevel(repo);
  const recoveryRef = await recordRecovery(top, sessionId, {
    kind: 'restore',
    paths: found.paths,
    at: now,
  });
  try {
    return {
      recoveryRef,
      ...(await applyFromSource(top, ref, found.paths, recoveryRef)),
    };
  } catch (e) {
    throw partway(e, recoveryRef);
  }
}

/** Files new or modified since the session's first snapshot (null: no snapshots). */
export async function changedSinceFirstSnapshot(
  repo: string,
  sessionId: string,
): Promise<{
  root: string;
  entries: { path: string; change: 'new' | 'edited' }[];
} | null> {
  const turns = await listTurnSnapshots(repo, sessionId);
  if (turns.length === 0) return null;
  const top = await topLevel(repo);
  const entries: { path: string; change: 'new' | 'edited' }[] = [];
  for (const e of await rawDiff(
    top,
    turnRef(sessionId, turns[0]),
    await workingTreeSha(top),
  )) {
    if (e.status === 'D') continue;
    entries.push({
      path: join(top, e.path),
      change: e.status === 'A' ? 'new' : 'edited',
    });
  }
  return { root: top, entries };
}

/** Delete every ref of a session (snapshots and recovery points). */
export async function pruneSessionRefs(
  repo: string,
  sessionId: string,
): Promise<number> {
  if (!(await isGitRepo(repo))) return 0;
  const r = await git(repo, [
    'for-each-ref',
    '--format=%(refname)',
    sessionPrefix(sessionId),
  ]);
  if (r.code !== 0) return 0;
  let n = 0;
  for (const ref of r.stdout.split('\n').filter(Boolean)) {
    if (!ref.startsWith(sessionPrefix(sessionId))) continue;
    await run(repo, ['update-ref', '-d', ref], {});
    n++;
  }
  return n;
}
