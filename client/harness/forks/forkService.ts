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
  KEEP_WAIT_ORIGINAL,
  forkTurnAllowed,
} from '../../../shared/harness/forks';
import type { HarnessKind } from '../../../shared/harness/types';
import { git } from '../../studio/agent/finish/gitExec';
import {
  addForkWorktree,
  changedPaths,
  diffTrees,
  forkBase,
  forkBaseRef,
  ignoredOnlyIn,
  keepPlan,
  keepSide,
  removeForkWorktree,
  repoRootOf,
  sideStats,
  treeOf,
  unsavedIn,
} from '../git/forkTrees';
import {
  recordRecovery,
  setAsideRecovery,
  treeEntries,
} from '../git/turnSnapshots';
import { deleteSessionGuarded, type IndexDeps } from '../index/sessionIndex';
import { deleteCodexSession, type CodexDeps } from '../index/codexSessions';
import { mainFolderOf } from '../ui/compareModel';
import { inside, real } from './forkGuard';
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
  /** Of these sessions, the ones that may be writing files now (sessionBusy.ts). */
  busy: (sessionIds: string[]) => Promise<string[]>;
  /** The session's conversation is still on this computer. */
  sessionExists: (harness: HarnessKind, sessionId: string) => Promise<boolean>;
  /** Stop the session's proxy; fine when it is not running, throws when it goes on. */
  stopProxy: (harness: HarnessKind, sessionId: string) => Promise<void>;
  now: () => number;
  newId: () => string;
}

const SUMMARY_CAP = 300;
const KEEP_WAIT = 'Wait for both to finish';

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
  const records = await readForks(d.fs, d.home);
  const sourceRec = records.find((r) => r.forkId === p.sessionId);
  // A link from before Keep names a worktree that is gone.
  const sourceCwd = realOr(
    sourceRec !== undefined && !inWorktree(sourceRec)
      ? mainFolderOf(sourceRec)
      : p.cwd,
  );
  const sourceTop = await repoRootOf(sourceCwd);
  if (sourceTop === null) return { ok: false, error: 'Forks need a git repo' };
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

/** The source was a fork, running in its own worktree (gone or not). */
function madeIn(source: ForkRecord, rec: ForkRecord): boolean {
  return (
    source.forkId === rec.sourceSessionId &&
    inside(real(source.worktree), real(rec.sourceCwd))
  );
}

/**
 * Where Keep counts a fork's changes from: the fork point in the main folder. A
 * fork of a fork started from its parent's worktree, so the parent's work is part
 * of what Keep brings over; walk up while the source was a fork in its worktree.
 */
export function keepBaseOf(records: ForkRecord[], rec: ForkRecord): string {
  const seen = new Set<string>();
  let top = rec;
  while (top.keepBase === undefined && !seen.has(top.forkId)) {
    seen.add(top.forkId);
    const from = top;
    const src = records.find((r) => madeIn(r, from));
    if (src === undefined) break;
    top = src;
  }
  return top.keepBase ?? top.baseCommit;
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
    if (!inWorktree(rec)) return { top: rec.repoRoot, cwd: mainFolderOf(rec) };
    // Without its .git file, git would read the files of a repo further up.
    const top = await repoRootOf(rec.worktree);
    if (top === null || realOr(top) !== realOr(rec.worktree))
      throw new Error(`${rec.worktree} is no longer a git worktree`);
    return { top: rec.worktree, cwd: rec.cwd };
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

/** The session was deleted. A fork from the start has no conversation until its first message. */
async function isGone(
  d: ForkServiceDeps,
  harness: HarnessKind,
  sessionId: string,
  rec: ForkRecord | undefined,
): Promise<boolean> {
  if (rec?.sourceTurn === 0) return false;
  return !(await d.sessionExists(harness, sessionId).catch(() => true));
}

interface SideTree {
  rec: ForkRecord | undefined;
  /** Its folder's top level, and that folder as a tree. */
  top: string;
  tree: string;
}

/** What Keep would do for the kept side: null when it already is the main folder. */
function keepInput(
  records: ForkRecord[],
  pair: Pair,
  keep: SideTree,
  otherSide: SideTree,
): Parameters<typeof keepPlan>[0] | null {
  const repo = pair.baseRec.repoRoot;
  if (realOr(keep.top) === realOr(repo)) return null;
  return {
    repo,
    base: keepBaseOf(records, keep.rec ?? pair.baseRec),
    keepTree: keep.tree,
    otherTree: otherSide.tree,
    keepDir: keep.top,
  };
}

async function keepFiles(
  mainTree: () => Promise<string>,
  ...args: Parameters<typeof keepInput>
): Promise<{ all: number; deletes: number }> {
  const o = keepInput(...args);
  if (o === null) return { all: 0, deletes: 0 };
  const plan = await keepPlan(o);
  const [kept, main] = await Promise.all([
    treeEntries(o.repo, o.keepTree),
    mainTree().then((t) => treeEntries(o.repo, t)),
  ]);
  return {
    all: plan.paths.length + plan.loose.length,
    deletes: plan.paths.filter((p) => !kept.has(p) && main.has(p)).length,
  };
}

export async function compareForks(
  d: ForkServiceDeps,
  p: { a: SideRef; b: SideRef },
): Promise<ForkCompare | { error: string }> {
  try {
    const records = await readForks(d.fs, d.home);
    const pair = pairOf(records, p.a.sessionId, p.b.sessionId);
    if ('error' in pair) return pair;
    const repo = pair.baseRec.repoRoot;
    const base = pair.baseRec.baseCommit;
    const harness = pair.baseRec.harness;
    const side = async (
      ref: SideRef,
      rec: ForkRecord | undefined,
    ): Promise<{ side: ForkSide; at: SideTree }> => {
      const dir = await sideDir(rec, ref.cwd, repo);
      const tree = await treeOf(dir.top);
      const files = await sideStats(repo, base, tree, dir.top);
      const ignored =
        rec !== undefined && inWorktree(rec)
          ? await ignoredOnlyIn(rec.worktree, repo)
          : undefined;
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
        side: {
          sessionId: ref.sessionId,
          title,
          cwd: dir.cwd,
          status: rec?.status ?? 'source',
          summary: summary.slice(0, SUMMARY_CAP),
          files,
          added: files.reduce((n, f) => n + f.added, 0),
          removed: files.reduce((n, f) => n + f.removed, 0),
          ...(notes.length > 0 ? { baseNote: notes.join('. ') } : {}),
          ...(ignored !== undefined && ignored.total > 0
            ? { ignored: ignored.paths, ignoredCount: ignored.total }
            : {}),
          ...((await isGone(d, harness, ref.sessionId, rec))
            ? { gone: true }
            : {}),
        },
        at: { rec, top: dir.top, tree },
      };
    };
    const [a, b] = await Promise.all([side(p.a, pair.a), side(p.b, pair.b)]);
    let main: Promise<string> | undefined;
    const mainTree = (): Promise<string> => (main ??= treeOf(repo));
    const [keepA, keepB] = await Promise.all([
      keepFiles(mainTree, records, pair, a.at, b.at),
      keepFiles(mainTree, records, pair, b.at, a.at),
    ]);
    return {
      a: a.side,
      b: b.side,
      baseCommit: base,
      keep: { a: keepA.all, b: keepB.all },
      keepDeletes: { a: keepA.deletes, b: keepB.deletes },
    };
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
export const KEEP_GONE = 'That session was deleted, so it cannot be kept';
export const KEEP_NOT_STOPPED =
  'A session did not stop, so nothing was changed. Try again.';

/**
 * Save a fork's files under its own id, so "Restore what Undo replaced" in its
 * session can bring them into the main folder. Null when that failed.
 */
async function saveForkFiles(
  records: ForkRecord[],
  rec: ForkRecord,
  tree: string,
  at: number,
): Promise<string | null> {
  try {
    return await recordRecovery(
      rec.worktree,
      rec.forkId,
      {
        kind: 'restore',
        fork: true,
        paths: await changedPaths(rec.repoRoot, keepBaseOf(records, rec), tree),
        at,
      },
      tree,
    );
  } catch (e) {
    console.error('harness-index: saving a fork before Keep failed', e);
    return null;
  }
}

/**
 * Remove a fork's worktree if every file in it is saved: its tree is the one just
 * recorded, and nothing else (but ignored files) is there. False: it was left.
 */
async function removeIfSaved(
  rec: ForkRecord,
  tree: string,
  /** Its files that Keep wrote to the main folder, and those it could not. */
  kept: { written: string[]; skipped: string[] },
): Promise<boolean> {
  try {
    const written = new Set(kept.written);
    if (
      (await treeOf(rec.worktree)) !== tree ||
      kept.skipped.some((p) => existsSync(join(rec.worktree, p))) ||
      (await unsavedIn(rec.worktree, tree)).some((p) => !written.has(p))
    )
      return false;
    await removeForkWorktree(rec.repoRoot, rec.worktree);
  } catch (e) {
    console.error('harness-index: removing a fork worktree failed', e);
  }
  return !existsSync(rec.worktree);
}

export async function keepFork(
  d: ForkServiceDeps,
  p: { keep: SideRef; other: SideRef; live: string[] },
): Promise<ForkKeepResult> {
  const keepId = p.keep.sessionId;
  const otherId = p.other.sessionId;
  if (p.live.includes(keepId) || p.live.includes(otherId))
    return { ok: false, error: KEEP_WAIT };
  let locked: string | null = null;
  let wrote: string | null = null;
  // The forks' own recovery points, for menus they need only once they moved.
  const points: { repo: string; ref: string }[] = [];
  const dropPoints = async (): Promise<void> => {
    for (const p of points.splice(0))
      await setAsideRecovery(p.repo, p.ref, { keep: false });
  };
  try {
    const records = await readForks(d.fs, d.home);
    const pair = pairOf(records, keepId, otherId);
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
    if (await isGone(d, pair.baseRec.harness, keepId, pair.a))
      return { ok: false, error: KEEP_GONE };
    // Asked here too, whatever the caller saw. The family's sessions that work in
    // the main folder must be still as well: Keep writes there.
    const inMain = [
      pair.baseRec.rootSessionId,
      ...records
        .filter(
          (r) =>
            r.rootSessionId === pair.baseRec.rootSessionId && !inWorktree(r),
        )
        .map((r) => r.forkId),
    ].filter((id) => id !== keepId && id !== otherId);
    const busy = await d.busy([keepId, otherId, ...inMain]);
    if (busy.includes(keepId) || busy.includes(otherId))
      return { ok: false, error: KEEP_WAIT };
    if (busy.length > 0) return { ok: false, error: KEEP_WAIT_ORIGINAL };
    // Nothing may write into the trees while Keep reads them.
    try {
      await Promise.all(forks.map((r) => d.stopProxy(r.harness, r.forkId)));
    } catch (e) {
      console.error('harness-index: stopping a fork before Keep failed', e);
      return { ok: false, error: KEEP_NOT_STOPPED };
    }
    // The same folders Compare showed.
    const [dk, dother] = await Promise.all([
      sideDir(pair.a, p.keep.cwd, repo),
      sideDir(pair.b, p.other.cwd, repo),
    ]);
    const [keepTree, otherTree] = await Promise.all([
      treeOf(dk.top),
      treeOf(dother.top),
    ]);
    // Saved before anything is written: a fork that cannot be saved keeps its folder.
    const at = d.now();
    const folders: { rec: ForkRecord; tree: string; saved: boolean }[] = [];
    for (const [rec, tree] of [
      [pair.a, keepTree],
      [pair.b, otherTree],
    ] as const) {
      if (rec === undefined || !inWorktree(rec)) continue;
      const ref = await saveForkFiles(records, rec, tree, at);
      if (ref !== null) points.push({ repo, ref });
      folders.push({ rec, tree, saved: ref !== null });
    }
    const input = keepInput(
      records,
      pair,
      { rec: pair.a, top: dk.top, tree: keepTree },
      { rec: pair.b, top: dother.top, tree: otherTree },
    );
    // The kept side already is the main folder: nothing to write.
    const r: ForkKeepResult =
      input === null
        ? { ok: true, recoveryRef: '', written: [], deleted: [], skipped: [] }
        : await keepSide({ ...input, mainDir: repo, sessionId: keepId });
    if (!r.ok) {
      await dropPoints();
      return r;
    }
    wrote = r.recoveryRef;
    await updateForks(d.fs, d.home, (all) =>
      all.map((rec): ForkRecord => {
        if (rec.forkId === keepId)
          return { ...rec, status: 'kept', endedAt: at };
        if (rec.forkId === otherId)
          return { ...rec, status: 'discarded', endedAt: at };
        return rec;
      }),
    );
    const leftFolders: string[] = [];
    for (const f of folders) {
      const kept =
        f.rec.forkId === keepId
          ? { written: r.written, skipped: r.skipped.map((s) => s.path) }
          : { written: [], skipped: [] };
      if (!f.saved || !(await removeIfSaved(f.rec, f.tree, kept)))
        leftFolders.push(f.rec.worktree);
    }
    return leftFolders.length > 0 ? { ...r, leftFolders } : r;
  } catch (e) {
    // Both forks are still active in their own folders.
    await dropPoints();
    if (wrote !== null && locked !== null && wrote !== '')
      wrote = await setAsideRecovery(locked, wrote, { keep: true });
    return {
      ok: false,
      error: wrote
        ? `The files were kept, but saving that failed (${errText(e)}). Both folders are still there. The main folder from before is saved in ${wrote}.`
        : `Keep failed: ${errText(e)}`,
    };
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
  // Forks made from it count their work for Keep from where its own chain starts.
  // (That commit is an ancestor of their pinned base, so git keeps it.)
  await updateForks(d.fs, d.home, (all) =>
    all
      .map((r) => (madeIn(rec, r) ? { ...r, keepBase: keepBaseOf(all, r) } : r))
      .filter((r) => r.forkId !== rec.forkId),
  );
}

const NOT_FOUND = /not found/i;

/**
 * A fork's transcript, wherever it is: a fork from the start has it under its own
 * worktree's project folder, or nowhere before its first message.
 */
async function deleteForkTranscript(
  d: IndexDeps,
  id: string,
  dir?: string,
): Promise<void> {
  try {
    await d.deleteSdkSession(id, dir);
    return;
  } catch (e) {
    if (!NOT_FOUND.test(errText(e))) throw e;
  }
  try {
    await d.deleteSdkSession(id);
  } catch (e) {
    if (!NOT_FOUND.test(errText(e))) throw e;
  }
}

/** Delete a Codex thread; a fork's refs live in the main repo, and it is forgotten. */
export async function deleteCodexThread(
  d: CodexDeps,
  f: Pick<ForkServiceDeps, 'fs' | 'home'>,
  p: { sessionId: string; live: string[] },
): Promise<{ ok: boolean }> {
  const fork = await forkRecordOf(f, p.sessionId).catch((e: unknown) => {
    console.error('harness-index: reading fork records failed', e);
    return undefined;
  });
  const res = await deleteCodexSession(d, p.sessionId, p.live, fork?.repoRoot);
  if (res.ok && fork !== undefined) {
    await forgetFork(f, fork).catch((e: unknown) => {
      console.error('harness-index: forgetting a deleted fork failed', e);
    });
  }
  return res;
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
    { ...d, deleteSdkSession: (id, dir) => deleteForkTranscript(d, id, dir) },
    p.sessionId,
    fork.sourceCwd,
    p.live,
    // A fork from the start writes under its worktree's project folder.
    { alsoDirs: [fork.repoRoot, fork.cwd], refsCwd: fork.repoRoot },
  );
  if (res.ok) {
    await forgetFork(f, fork).catch((e: unknown) => {
      console.error('harness-index: forgetting a deleted fork failed', e);
    });
  }
  return res;
}
