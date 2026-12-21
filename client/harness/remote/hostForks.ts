// Forks from a phone, answered by the computer link. A phone names sessions only:
// every folder comes from this computer's own fork records and session rows, both
// sides of a pair must belong to one fork family, and which sessions are busy is
// checked here, whatever the phone sent. Replies are cut to fit a relayed frame and
// say so (`truncated`, `fileCount`, `skippedCount`).
import type {
  ForkCompare,
  ForkCreateResult,
  ForkDiff,
  ForkKeepResult,
  ForkRecord,
  ForkSide,
} from '../../../shared/harness/forks';
import { forkBlockedReason } from '../../../shared/harness/forks';
import {
  ForkPhoneCreateSchema,
  ForkPhonePairSchema,
  MAX_FRAME_BYTES,
  PHONE_TEXT_MAX,
  jsonBytes,
  type ForkFamilyResult,
} from '../../../shared/harness/remote';
import {
  ProxySnapshotSchema,
  StatusSchema,
} from '../../../shared/harness/schemas';
import type { HarnessKind } from '../../../shared/harness/types';
import { capDiff } from '../git/changesQueries';
import { cwdFor, isBusy, keepCount } from '../ui/compareModel';
import type { SeenState } from '../ui/sessionMarks';
import type { HostTasks } from './remoteHost';

interface Side {
  sessionId: string;
  cwd: string;
}

/** The index task's fork service (client/harness/forks/forkService.ts). */
export interface ForkBackend {
  records(): Promise<ForkRecord[]>;
  create(p: {
    harness: HarnessKind;
    sessionId: string;
    cwd: string;
    turn: number;
    title: string;
  }): Promise<ForkCreateResult>;
  compare(p: { a: Side; b: Side }): Promise<ForkCompare | { error: string }>;
  diff(p: { a: Side; b: Side }): Promise<ForkDiff | { error: string }>;
  keep(p: { keep: Side; other: Side; live: string[] }): Promise<ForkKeepResult>;
  seen(): Promise<SeenState>;
  markSeen(sessionId: string, at: number): Promise<void>;
}

const FORK_METHODS = [
  'forkList',
  'forkCreate',
  'forkCompare',
  'forkDiff',
  'forkKeep',
  'forkSeen',
] as const;
type ForkMethod = (typeof FORK_METHODS)[number];

export function isForkMethod(m: string): m is ForkMethod {
  return (FORK_METHODS as readonly string[]).includes(m);
}

export const NOT_FAMILY =
  'These two are not forks of the same session, or one of them was deleted.';
export const UNKNOWN_SESSION = 'That session is not on this computer.';
export const TURN_RUNNING = 'Wait for the turn to finish';

/** Room left in a relayed frame for the reply's envelope. */
const BUDGET = MAX_FRAME_BYTES - 4096;
const TITLE_MAX = 200;
/** At most this many paths per list of a Keep reply. */
const KEEP_PATHS_MAX = 200;

/** The root of the family a session belongs to; null when it is in none. */
export function familyRoot(records: ForkRecord[], id: string): string | null {
  const own = records.find((r) => r.forkId === id);
  if (own !== undefined) return own.rootSessionId;
  return records.some((r) => r.rootSessionId === id) ? id : null;
}

function orThrow<T extends object>(r: T | { error: string }): T {
  if ('error' in r) throw new Error(r.error);
  return r;
}

/** Drop binary patch bodies: a phone shows only that the file differs. */
export function withoutBinaryBodies(diff: string): string {
  if (!diff.includes('\nGIT binary patch\n')) return diff;
  let skip = false;
  return diff
    .split('\n')
    .filter((line) => {
      if (line.startsWith('diff --git ')) skip = false;
      if (skip) return false;
      // Never file text: those lines start with a space, + or -.
      if (line === 'GIT binary patch') skip = true;
      return true;
    })
    .join('\n');
}

/** The diff cut to the phone's text limit, and to a frame's bytes (text is not all ASCII). */
export function fitDiff(d: ForkDiff): ForkDiff {
  const full = withoutBinaryBodies(d.text);
  let max = PHONE_TEXT_MAX;
  let c = capDiff(full, max);
  while (jsonBytes(c.diff) > BUDGET) {
    max = Math.floor(max / 2);
    c = capDiff(full, max);
  }
  return { text: c.diff, truncated: d.truncated || c.truncated === true };
}

/** The first files of each side, as many as fit; the counts stay the real ones. */
export function fitCompare(cmp: ForkCompare): ForkCompare {
  const cut = (s: ForkSide, n: number): ForkSide => ({
    ...s,
    title: s.title.slice(0, TITLE_MAX),
    files: s.files.slice(0, n),
    ...(s.files.length > n ? { fileCount: s.files.length } : {}),
  });
  let n = Math.max(cmp.a.files.length, cmp.b.files.length);
  let out: ForkCompare = { ...cmp, a: cut(cmp.a, n), b: cut(cmp.b, n) };
  while (jsonBytes(out) > BUDGET && n > 0) {
    n = Math.floor(n / 2);
    out = {
      ...cmp,
      a: cut(cmp.a, n),
      b: cut(cmp.b, n),
      changedPaths: keepCount(cmp.a, cmp.b),
    };
  }
  return out;
}

/** Keep ran: its reply must reach the phone, so the path lists are cut to fit. */
export function fitKeep(r: ForkKeepResult): ForkKeepResult {
  if (!r.ok) return r;
  let n = KEEP_PATHS_MAX;
  const cut = (): ForkKeepResult => ({
    ...r,
    written: r.written.slice(0, n),
    deleted: r.deleted.slice(0, n),
    skipped: r.skipped.slice(0, n),
    ...(r.skipped.length > n ? { skippedCount: r.skipped.length } : {}),
  });
  let out = cut();
  while (jsonBytes(out) > BUDGET && n > 0) {
    n = Math.floor(n / 2);
    out = cut();
  }
  return out;
}

export function createHostForks(o: {
  forks: ForkBackend;
  tasks: Pick<HostTasks, 'liveSessions' | 'call' | 'harnessOf'>;
  /** The session's folder from this computer's own records. */
  sessionCwd(sessionId: string): Promise<string | null>;
  sessionRunning(sessionId: string): Promise<boolean>;
  now(): number;
}): (
  method: ForkMethod,
  sessionId: string,
  payload: unknown,
) => Promise<unknown> {
  const { forks, tasks } = o;

  /** Both sides with this computer's own folders, or a refusal. */
  const pair = async (
    method: ForkMethod,
    first: string,
    payload: unknown,
  ): Promise<{ first: Side; other: Side }> => {
    const p = ForkPhonePairSchema.safeParse(payload);
    if (!p.success) throw new Error(`Bad ${method} request`);
    const other = p.data.other;
    const records = await forks.records();
    const root = familyRoot(records, first);
    if (first === other || root === null || root !== familyRoot(records, other))
      throw new Error(NOT_FAMILY);
    const side = async (sessionId: string): Promise<Side> => {
      const cwd = cwdFor(sessionId, records) ?? (await o.sessionCwd(sessionId));
      if (cwd === null || cwd === '') throw new Error(UNKNOWN_SESSION);
      return { sessionId, cwd };
    };
    return { first: await side(first), other: await side(other) };
  };

  /** Working, waiting or queued; a proxy that does not answer might be mid-turn. */
  const busy = async (sessionId: string, live: string[]): Promise<boolean> => {
    if (!live.includes(sessionId)) return false;
    try {
      if (await o.sessionRunning(sessionId)) return true;
      const s = StatusSchema.safeParse(await tasks.call(sessionId, 'status'));
      return !s.success || isBusy({ ...s.data, sessionId });
    } catch {
      return true;
    }
  };

  const list = async (sessionId: string): Promise<ForkFamilyResult> => {
    const all = await forks.records();
    const root = familyRoot(all, sessionId);
    const records =
      root === null ? [] : all.filter((r) => r.rootSessionId === root);
    const now = o.now();
    if (records.length === 0)
      return { records, live: [], seen: { since: now, seen: {} }, now };
    const ids = new Set([root ?? sessionId, ...records.map((r) => r.forkId)]);
    const running = (await tasks.liveSessions()).filter((id) => ids.has(id));
    const live = await Promise.all(
      running.map(async (id) => {
        const r = await tasks
          .call(id, 'status')
          .then((s) => StatusSchema.safeParse(s))
          .catch(() => null);
        if (r?.success !== true) return [];
        const { state, pending, agents, lastTurnEndedAt } = r.data;
        return [
          {
            sessionId: id,
            state,
            pending,
            ...(agents !== undefined ? { agents } : {}),
            ...(lastTurnEndedAt !== undefined ? { lastTurnEndedAt } : {}),
          },
        ];
      }),
    );
    const s = await forks.seen();
    return {
      records,
      live: live.flat(),
      seen: {
        since: s.since,
        seen: Object.fromEntries(
          Object.entries(s.seen).filter(([id]) => ids.has(id)),
        ),
      },
      now,
    };
  };

  const create = async (
    sessionId: string,
    payload: unknown,
  ): Promise<ForkCreateResult> => {
    const p = ForkPhoneCreateSchema.safeParse(payload);
    if (!p.success) throw new Error('Bad forkCreate request');
    const { turn, title } = p.data;
    // Listing the rows for the folder also teaches the tasks each session's harness.
    const cwd = await o.sessionCwd(sessionId);
    if (cwd === null || cwd === '') throw new Error(UNKNOWN_SESSION);
    const rec = (await forks.records()).find((r) => r.forkId === sessionId);
    const live = (await tasks.liveSessions()).includes(sessionId);
    const harness = rec?.harness ?? tasks.harnessOf?.(sessionId) ?? 'claude';
    // Only finished turns fork (ruling 6); the phone may be behind.
    let noFork: string | undefined;
    if (live) {
      const s = ProxySnapshotSchema.safeParse(
        await tasks.call(sessionId, 'attach'),
      );
      if (!s.success) throw new Error('The session sent a malformed snapshot.');
      const { state } = s.data;
      if ((state === 'running' || state === 'needs_you') && turn >= s.data.turn)
        return { ok: false, error: TURN_RUNNING };
      noFork = s.data.noFork;
    }
    const blocked = forkBlockedReason(harness, turn, noFork);
    if (blocked !== undefined) return { ok: false, error: blocked };
    return forks.create({ harness, sessionId, cwd, turn, title });
  };

  return async (method, sessionId, payload) => {
    switch (method) {
      case 'forkList':
        return list(sessionId);
      case 'forkCreate':
        return create(sessionId, payload);
      case 'forkCompare': {
        const s = await pair(method, sessionId, payload);
        return fitCompare(
          orThrow(await forks.compare({ a: s.first, b: s.other })),
        );
      }
      case 'forkDiff': {
        const s = await pair(method, sessionId, payload);
        return fitDiff(orThrow(await forks.diff({ a: s.first, b: s.other })));
      }
      case 'forkKeep': {
        const s = await pair(method, sessionId, payload);
        const running = await tasks.liveSessions();
        const ids = [s.first.sessionId, s.other.sessionId];
        const state = await Promise.all(ids.map((id) => busy(id, running)));
        return fitKeep(
          await forks.keep({
            keep: s.first,
            other: s.other,
            live: ids.filter((_, i) => state[i]),
          }),
        );
      }
      case 'forkSeen': {
        const known = (await forks.records()).some(
          (r) => r.forkId === sessionId,
        );
        if (!known) throw new Error('That session is not a fork.');
        // This computer's clock, not the phone's.
        await forks.markSeen(sessionId, o.now());
        return { ok: true };
      }
    }
  };
}
