// Fork create / list / compare / diff / keep for the harness-index task. Git
// lives in ../git/forkTrees; everything else (records, the forker, proxies,
// transcripts) is injected so tests run on temp repos with fakes. Design:
// docs/superpowers/specs/2026-12-20-harness-ui-forks-design.md
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import type {
  ConversationForker,
  ForkCompare,
  ForkDiff,
  ForkKeepResult,
  ForkRecord,
  ForkSide,
} from '../../../shared/harness/forks';
import type { HarnessKind } from '../../../shared/harness/types';
import { git } from '../../studio/agent/finish/gitExec';
import {
  addForkWorktree,
  diffTrees,
  forkBase,
  forkBaseRef,
  keepSide,
  removeForkWorktree,
  repoRootOf,
  sideStats,
  treeOf,
} from '../git/forkTrees';
import { readForks, updateForks, type ForkStoreFs } from './forkStore';

export interface SideRef {
  sessionId: string;
  cwd: string;
}

export interface ForkServiceDeps {
  home: string;
  fs: ForkStoreFs;
  forkerFor: (h: HarnessKind) => ConversationForker | undefined;
  /** The last assistant text after `afterTurn`; '' when none or unknown. */
  readSummary: (o: {
    harness: HarnessKind;
    sessionId: string;
    cwd: string;
    afterTurn: number;
  }) => Promise<string>;
  /** A session's title for a side that has no record (the source). */
  titleOf: (o: {
    harness: HarnessKind;
    sessionId: string;
    cwd: string;
  }) => Promise<string>;
  /** Stop the session's proxy; fine when it is not running. */
  stopProxy: (harness: HarnessKind, sessionId: string) => Promise<void>;
  now: () => number;
  newId: () => string;
}

const SUMMARY_CAP = 300;

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function realOr(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** An active fork whose worktree is still on disk. */
function inWorktree(r: ForkRecord): boolean {
  return r.status === 'active' && existsSync(r.worktree);
}

export async function listForks(
  d: ForkServiceDeps,
  rootSessionId?: string,
): Promise<ForkRecord[]> {
  const all = await readForks(d.fs, d.home);
  return rootSessionId === undefined
    ? all
    : all.filter((r) => r.rootSessionId === rootSessionId);
}

export async function createFork(
  d: ForkServiceDeps,
  p: {
    harness: HarnessKind;
    sessionId: string;
    cwd: string;
    turn: number;
    title: string;
  },
): Promise<{ ok: true; record: ForkRecord } | { ok: false; error: string }> {
  const forker = d.forkerFor(p.harness);
  if (!forker) return { ok: false, error: `Forks are not available here yet` };
  const sourceCwd = realOr(p.cwd);
  const sourceTop = await repoRootOf(sourceCwd);
  if (sourceTop === null) return { ok: false, error: 'Forks need a git repo' };
  const records = await readForks(d.fs, d.home);
  const sourceRec = records.find((r) => r.forkId === p.sessionId);
  // A fork of a fork still belongs to the main repo, not the source's worktree.
  const repoRoot = sourceRec?.repoRoot ?? sourceTop;
  const tempId = d.newId();
  const worktree = join(d.home, '.ugly-code', 'forks', tempId);
  let added = false;
  try {
    const base = await forkBase(sourceTop, p.sessionId, p.turn);
    await addForkWorktree(repoRoot, worktree, base.commit, tempId);
    added = true;
    const cwd = join(worktree, relative(sourceTop, sourceCwd));
    mkdirSync(cwd, { recursive: true });
    const { sessionId: forkId } = await forker.fork({
      sourceSessionId: p.sessionId,
      sourceCwd,
      turn: p.turn,
      title: p.title,
      newCwd: cwd,
    });
    // Pin the base under the fork's own id, so deleting the session prunes it.
    if (forkId !== tempId) {
      const pin = await git(repoRoot, [
        'update-ref',
        forkBaseRef(forkId),
        base.commit,
      ]);
      if (pin.code !== 0) throw new Error(pin.stderr.trim());
      await git(repoRoot, ['update-ref', '-d', forkBaseRef(tempId)]);
    }
    const record: ForkRecord = {
      forkId,
      harness: p.harness,
      sourceSessionId: p.sessionId,
      rootSessionId: sourceRec?.rootSessionId ?? p.sessionId,
      sourceTurn: p.turn,
      repoRoot,
      sourceCwd,
      cwd,
      worktree,
      baseCommit: base.commit,
      baseIsTurnEnd: base.isTurnEnd,
      title: p.title,
      createdAt: d.now(),
      status: 'active',
    };
    await updateForks(d.fs, d.home, (all) => [
      ...all.filter((r) => r.forkId !== forkId),
      record,
    ]);
    return { ok: true, record };
  } catch (e) {
    if (added) {
      await removeForkWorktree(repoRoot, worktree).catch((err: unknown) => {
        console.error('harness-index: removing a failed fork failed', err);
      });
      await git(repoRoot, ['update-ref', '-d', forkBaseRef(tempId)]).catch(
        () => undefined,
      );
    }
    return { ok: false, error: `Could not fork: ${errText(e)}` };
  }
}

interface Pair {
  a: ForkRecord | undefined;
  b: ForkRecord | undefined;
  /** The record whose fork point is used. */
  baseRec: ForkRecord;
  /** Set when the fork point is not the pair's own (unrelated sides). */
  note?: string;
}

function pairOf(
  records: ForkRecord[],
  aId: string,
  bId: string,
): Pair | { error: string } {
  const a = records.find((r) => r.forkId === aId);
  const b = records.find((r) => r.forkId === bId);
  if (b?.sourceSessionId === aId) return { a, b, baseRec: b };
  if (a?.sourceSessionId === bId) return { a, b, baseRec: a };
  if (b) {
    // Siblings from the same turn share a fork point.
    const same =
      a?.sourceSessionId === b.sourceSessionId && a.sourceTurn === b.sourceTurn;
    return same
      ? { a, b, baseRec: b }
      : { a, b, baseRec: b, note: "Compared from B's fork point" };
  }
  if (a) return { a, b, baseRec: a, note: "Compared from A's fork point" };
  return { error: 'Neither session is a fork' };
}

/** The folder whose files a side shows: its worktree, else its repo root. */
async function sideDir(
  rec: ForkRecord | undefined,
  cwd: string,
  fallback: string,
): Promise<{ top: string; cwd: string }> {
  if (rec) {
    return inWorktree(rec)
      ? { top: rec.worktree, cwd: rec.cwd }
      : { top: rec.repoRoot, cwd: rec.sourceCwd };
  }
  const top = (await repoRootOf(realOr(cwd))) ?? fallback;
  return { top, cwd };
}

/** Turns of this side's transcript that came before the fork point. */
function turnsBefore(
  id: string,
  own: ForkRecord | undefined,
  pair: Pair,
): number {
  if (own) return own.sourceTurn;
  if (pair.baseRec.sourceSessionId === id) return pair.baseRec.sourceTurn;
  return 0;
}

export async function compareForks(
  d: ForkServiceDeps,
  p: { a: SideRef; b: SideRef },
): Promise<ForkCompare | { error: string }> {
  try {
    const pair = pairOf(
      await readForks(d.fs, d.home),
      p.a.sessionId,
      p.b.sessionId,
    );
    if ('error' in pair) return pair;
    const repo = pair.baseRec.repoRoot;
    const base = pair.baseRec.baseCommit;
    const harness = pair.baseRec.harness;
    const side = async (
      ref: SideRef,
      rec: ForkRecord | undefined,
    ): Promise<ForkSide> => {
      const dir = await sideDir(rec, ref.cwd, repo);
      const files = await sideStats(repo, base, await treeOf(dir.top), dir.top);
      const summary = await d
        .readSummary({
          harness: rec?.harness ?? harness,
          sessionId: ref.sessionId,
          cwd: dir.cwd,
          afterTurn: turnsBefore(ref.sessionId, rec, pair),
        })
        .catch(() => '');
      const title =
        rec?.title ??
        (await d
          .titleOf({ harness, sessionId: ref.sessionId, cwd: dir.cwd })
          .catch(() => ''));
      const notes = [
        pair.note,
        rec && !rec.baseIsTurnEnd
          ? `Files are from when you forked, not from turn ${String(rec.sourceTurn)}`
          : undefined,
      ].filter((n): n is string => n !== undefined);
      return {
        sessionId: ref.sessionId,
        title,
        cwd: dir.cwd,
        status: rec?.status ?? 'source',
        summary: summary.slice(0, SUMMARY_CAP),
        files,
        added: files.reduce((n, f) => n + f.added, 0),
        removed: files.reduce((n, f) => n + f.removed, 0),
        ...(notes.length > 0 ? { baseNote: notes.join('. ') } : {}),
      };
    };
    const [a, b] = await Promise.all([side(p.a, pair.a), side(p.b, pair.b)]);
    return { a, b, baseCommit: base };
  } catch (e) {
    return { error: errText(e) };
  }
}

export async function diffForks(
  d: ForkServiceDeps,
  p: { a: SideRef; b: SideRef },
): Promise<ForkDiff | { error: string }> {
  try {
    const pair = pairOf(
      await readForks(d.fs, d.home),
      p.a.sessionId,
      p.b.sessionId,
    );
    if ('error' in pair) return pair;
    const repo = pair.baseRec.repoRoot;
    const [da, db] = await Promise.all([
      sideDir(pair.a, p.a.cwd, repo),
      sideDir(pair.b, p.b.cwd, repo),
    ]);
    const [ta, tb] = await Promise.all([treeOf(da.top), treeOf(db.top)]);
    return await diffTrees(repo, ta, tb);
  } catch (e) {
    return { error: errText(e) };
  }
}

/** The main-repo folder a non-fork side works in, from the record forked off it. */
async function sourceTop(
  records: ForkRecord[],
  id: string,
  repo: string,
): Promise<string> {
  const child = records.find((r) => r.sourceSessionId === id);
  return child ? ((await repoRootOf(child.sourceCwd)) ?? repo) : repo;
}

export async function keepFork(
  d: ForkServiceDeps,
  p: { keep: string; other: string; live: string[] },
): Promise<ForkKeepResult> {
  if (p.live.includes(p.keep) || p.live.includes(p.other))
    return { ok: false, error: 'Wait for both to finish' };
  try {
    const records = await readForks(d.fs, d.home);
    const pair = pairOf(records, p.keep, p.other);
    if ('error' in pair) return { ok: false, error: pair.error };
    const keepRec = pair.a;
    const otherRec = pair.b;
    const repo = pair.baseRec.repoRoot;
    const forks = [keepRec, otherRec].filter(
      (r): r is ForkRecord => r !== undefined,
    );
    // Nothing may write into the trees while Keep reads them.
    await Promise.all(
      forks.map((r) => d.stopProxy(r.harness, r.forkId).catch(() => undefined)),
    );
    const topOf = async (id: string, rec: ForkRecord | undefined) =>
      rec
        ? inWorktree(rec)
          ? rec.worktree
          : rec.repoRoot
        : await sourceTop(records, id, repo);
    const [keepTree, otherTree] = await Promise.all([
      topOf(p.keep, keepRec).then(treeOf),
      topOf(p.other, otherRec).then(treeOf),
    ]);
    const r = await keepSide({
      repo,
      base: pair.baseRec.baseCommit,
      keepTree,
      otherTree,
      mainDir: repo,
      sessionId: p.keep,
    });
    if (!r.ok) return r;
    for (const f of forks) {
      await removeForkWorktree(f.repoRoot, f.worktree).catch((e: unknown) => {
        console.error('harness-index: removing a fork worktree failed', e);
      });
    }
    const at = d.now();
    await updateForks(d.fs, d.home, (all) =>
      all.map((rec): ForkRecord => {
        if (rec.forkId === p.keep)
          return { ...rec, status: 'kept', endedAt: at };
        if (rec.forkId === p.other)
          return { ...rec, status: 'discarded', endedAt: at };
        return rec;
      }),
    );
    return r;
  } catch (e) {
    return { ok: false, error: `Keep failed: ${errText(e)}` };
  }
}
