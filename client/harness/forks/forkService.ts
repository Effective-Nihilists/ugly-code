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
import {
  CODEX_FORK_NEEDS_A_TURN,
  KEEP_SETTLED,
  forkTurnAllowed,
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
import { deleteSessionGuarded, type IndexDeps } from '../index/sessionIndex';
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
  /** Delete a conversation the forker made (cleanup after a failed create). */
  deleteConversation: (o: {
    harness: HarnessKind;
    sessionId: string;
    cwd: string;
  }) => Promise<void>;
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
  if (!forkTurnAllowed(p.harness, p.turn))
    return { ok: false, error: CODEX_FORK_NEEDS_A_TURN };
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
  let forkId: string | null = null;
  try {
    const base = await forkBase(sourceTop, p.sessionId, p.turn);
    await addForkWorktree(repoRoot, worktree, base.commit, tempId);
    added = true;
    const cwd = join(worktree, relative(sourceTop, sourceCwd));
    mkdirSync(cwd, { recursive: true });
    const made = await forker.fork({
      sourceSessionId: p.sessionId,
      sourceCwd,
      turn: p.turn,
      title: p.title,
      newCwd: cwd,
    });
    forkId = made.sessionId;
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
      ...all.filter((r) => r.forkId !== record.forkId),
      record,
    ]);
    return { ok: true, record };
  } catch (e) {
    // Leave nothing behind: the copied conversation, its ref, the worktree.
    if (forkId !== null) {
      const id = forkId;
      // Turn 0 made no transcript.
      if (p.turn > 0) {
        await d
          .deleteConversation({
            harness: p.harness,
            sessionId: id,
            cwd: sourceCwd,
          })
          .catch((err: unknown) => {
            console.error('harness-index: deleting a failed fork failed', err);
          });
      }
      await git(repoRoot, ['update-ref', '-d', forkBaseRef(id)]).catch(
        () => undefined,
      );
    }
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
        pair.baseRec.baseIsTurnEnd
          ? undefined
          : `Files are from when you forked, not from turn ${String(pair.baseRec.sourceTurn)}`,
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

/** Repos with a Keep running: a computer and a phone (or a phone's retry) can ask at once. */
const keeping = new Set<string>();

export const KEEP_RUNNING = 'Keep is already running';

export async function keepFork(
  d: ForkServiceDeps,
  p: { keep: SideRef; other: SideRef; live: string[] },
): Promise<ForkKeepResult> {
  const keepId = p.keep.sessionId;
  const otherId = p.other.sessionId;
  if (p.live.includes(keepId) || p.live.includes(otherId))
    return { ok: false, error: 'Wait for both to finish' };
  let locked: string | null = null;
  try {
    const pair = pairOf(await readForks(d.fs, d.home), keepId, otherId);
    if ('error' in pair) return { ok: false, error: pair.error };
    // A second Keep (double submit, a stale page) must not write the main folder again.
    if ([pair.a, pair.b].some((r) => r !== undefined && r.status !== 'active'))
      return { ok: false, error: KEEP_SETTLED };
    const repo = pair.baseRec.repoRoot;
    if (keeping.has(repo)) return { ok: false, error: KEEP_RUNNING };
    keeping.add(repo);
    locked = repo;
    const forks = [pair.a, pair.b].filter(
      (r): r is ForkRecord => r !== undefined,
    );
    // Nothing may write into the trees while Keep reads them.
    await Promise.all(
      forks.map((r) => d.stopProxy(r.harness, r.forkId).catch(() => undefined)),
    );
    // The same folders Compare showed.
    const [dk, dother] = await Promise.all([
      sideDir(pair.a, p.keep.cwd, repo),
      sideDir(pair.b, p.other.cwd, repo),
    ]);
    const [keepTree, otherTree] = await Promise.all([
      treeOf(dk.top),
      treeOf(dother.top),
    ]);
    const r = await keepSide({
      repo,
      base: pair.baseRec.baseCommit,
      keepTree,
      otherTree,
      mainDir: repo,
      sessionId: keepId,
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
        if (rec.forkId === keepId)
          return { ...rec, status: 'kept', endedAt: at };
        if (rec.forkId === otherId)
          return { ...rec, status: 'discarded', endedAt: at };
        return rec;
      }),
    );
    return r;
  } catch (e) {
    return { ok: false, error: `Keep failed: ${errText(e)}` };
  } finally {
    if (locked !== null) keeping.delete(locked);
  }
}

/** A fork's record, if the session is one. */
export async function forkRecordOf(
  d: Pick<ForkServiceDeps, 'fs' | 'home'>,
  sessionId: string,
): Promise<ForkRecord | undefined> {
  return (await readForks(d.fs, d.home)).find((r) => r.forkId === sessionId);
}

/**
 * The fork's session was deleted: its worktree goes (when still there) and
 * its record is dropped, so the family no longer lists a session that is gone.
 */
export async function forgetFork(
  d: Pick<ForkServiceDeps, 'fs' | 'home'>,
  rec: ForkRecord,
): Promise<void> {
  if (rec.status === 'active') {
    await removeForkWorktree(rec.repoRoot, rec.worktree).catch((e: unknown) => {
      console.error('harness-index: removing a deleted fork failed', e);
    });
  }
  await updateForks(d.fs, d.home, (all) =>
    all.filter((r) => r.forkId !== rec.forkId),
  );
}

/**
 * Delete a Claude session; a fork is deleted where its transcript is. The
 * forker wrote it with dir = sourceCwd, while the row's cwd is the worktree
 * and the refs live in the main repo. A deleted fork is then forgotten.
 */
export async function deleteClaudeSession(
  d: IndexDeps,
  f: Pick<ForkServiceDeps, 'fs' | 'home'>,
  p: { sessionId: string; cwd: string; live: string[] },
): Promise<{ ok: boolean }> {
  const fork = await forkRecordOf(f, p.sessionId).catch((e: unknown) => {
    console.error('harness-index: reading fork records failed', e);
    return undefined;
  });
  if (!fork) return deleteSessionGuarded(d, p.sessionId, p.cwd, p.live);
  const res = await deleteSessionGuarded(
    d,
    p.sessionId,
    fork.sourceCwd,
    p.live,
    { alsoDirs: [fork.repoRoot], refsCwd: fork.repoRoot },
  );
  if (res.ok) {
    await forgetFork(f, fork).catch((e: unknown) => {
      console.error('harness-index: forgetting a deleted fork failed', e);
    });
  }
  return res;
}
