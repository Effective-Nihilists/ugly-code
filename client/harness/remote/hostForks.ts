// Forks from a phone, answered by the computer link. A phone names sessions only:
// every folder comes from this computer's own fork records and session rows, both
// sides of a pair must belong to one fork family, and which sessions are busy is
// checked here, whatever the phone sent. Replies are cut to fit a relayed frame and
// say so (`truncated`, `fileCount`, `skippedCount`).
import type { z } from 'zod';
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
import { STATUS_TIMEOUT_MS, withTimeout } from '../proxy/withTimeout';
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
export const SESSION_SILENT = 'That session did not answer. Try again.';

/** A whole snapshot (a long chat) takes longer than a status; still inside the phone's wait. */
const SNAPSHOT_TIMEOUT_MS = 10_000;

/** Room left in a relayed frame for the reply's envelope. */
const BUDGET = MAX_FRAME_BYTES - 4096;
const TITLE_MAX = 200;
/** Bytes `"outside":true` adds to a file. */
const OUTSIDE_BYTES = 16;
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
  const bytes = (): number =>
    jsonBytes(out) + OUTSIDE_BYTES * (out.a.files.length + out.b.files.length);
  while (bytes() > BUDGET && n > 0) {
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

/**
 * A family whose records outgrow a frame loses its oldest settled forks first, then its
 * oldest active ones; the session asked about always stays. `omitted` says how many went.
 */
export function fitFamily(
  r: ForkFamilyResult,
  sessionId: string,
): ForkFamilyResult {
  const records = r.records.map((x) =>
    x.title.length > TITLE_MAX
      ? { ...x, title: x.title.slice(0, TITLE_MAX) }
      : x,
  );
  const settled = (x: ForkRecord): number => (x.status === 'active' ? 1 : 0);
  const order = records
    .filter((x) => x.forkId !== sessionId)
    .sort((a, b) => settled(a) - settled(b) || a.createdAt - b.createdAt);
  const make = (drop: number): ForkFamilyResult => {
    if (drop === 0) return { ...r, records };
    const gone = new Set(order.slice(0, drop).map((x) => x.forkId));
    return {
      ...r,
      records: records.filter((x) => !gone.has(x.forkId)),
      live: r.live.filter((l) => !gone.has(l.sessionId)),
      seen: {
        since: r.seen.since,
        seen: Object.fromEntries(
          Object.entries(r.seen.seen).filter(([id]) => !gone.has(id)),
        ),
      },
      omitted: drop,
    };
  };
  let out = make(0);
  for (let drop = 1; jsonBytes(out) > BUDGET && drop <= order.length; drop++)
    out = make(drop);
  return out;
}

export function createHostForks(o: {
  forks: ForkBackend;
  tasks: Pick<HostTasks, 'liveSessions' | 'call' | 'harnessOf'>;
  /** The session's folder from this computer's own records. */
  sessionCwd(sessionId: string): Promise<string | null>;
  sessionRunning(sessionId: string): Promise<boolean>;
  /** Whether the phone's file reads accept `path` in a session whose folder is `cwd`. */
  readable(path: string, cwd: string): Promise<boolean>;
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

  /** What a running session says of itself; null when it is silent or makes no sense. */
  const status = async (
    sessionId: string,
  ): Promise<z.infer<typeof StatusSchema> | null> => {
    try {
      const s = StatusSchema.safeParse(
        await withTimeout(tasks.call(sessionId, 'status'), STATUS_TIMEOUT_MS),
      );
      return s.success ? s.data : null;
    } catch {
      return null;
    }
  };

  /** Marks the files the phone could not open: outside that side's own folder. */
  const markOutside = async (s: ForkSide): Promise<ForkSide> => {
    const cwd = await o.sessionCwd(s.sessionId);
    const files = await Promise.all(
      s.files.map(async (f) =>
        f.kind === 'deleted' ||
        (cwd !== null && cwd !== '' && (await o.readable(f.abs, cwd)))
          ? f
          : { ...f, outside: true },
      ),
    );
    return { ...s, files };
  };

  /** Working, waiting or queued; a proxy that does not answer might be mid-turn. */
  const busy = async (sessionId: string, live: string[]): Promise<boolean> => {
    if (!live.includes(sessionId)) return false;
    try {
      const s = await status(sessionId);
      if (s === null || isBusy({ ...s, sessionId })) return true;
      // Queued messages show only in the snapshot.
      return await withTimeout(
        o.sessionRunning(sessionId),
        SNAPSHOT_TIMEOUT_MS,
      );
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
        const s = await status(id);
        // Silent: it may be mid-turn, so it is busy, never missing (that reads as idle).
        if (s === null)
          return { sessionId: id, state: 'running' as const, pending: 0 };
        const { state, pending, agents, lastTurnEndedAt } = s;
        return {
          sessionId: id,
          state,
          pending,
          ...(agents !== undefined ? { agents } : {}),
          ...(lastTurnEndedAt !== undefined ? { lastTurnEndedAt } : {}),
        };
      }),
    );
    const s = await forks.seen();
    return fitFamily(
      {
        records,
        live,
        seen: {
          since: s.since,
          seen: Object.fromEntries(
            Object.entries(s.seen).filter(([id]) => ids.has(id)),
          ),
        },
        now,
      },
      sessionId,
    );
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
        await withTimeout(
          tasks.call(sessionId, 'attach'),
          SNAPSHOT_TIMEOUT_MS,
        ).catch(() => {
          throw new Error(SESSION_SILENT);
        }),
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
        const cmp = fitCompare(
          orThrow(await forks.compare({ a: s.first, b: s.other })),
        );
        const [a, b] = await Promise.all([
          markOutside(cmp.a),
          markOutside(cmp.b),
        ]);
        return { ...cmp, a, b };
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
