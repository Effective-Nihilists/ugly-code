// Forks for the phone: the ForksApi the desktop's pill, popup and compare use, over the
// relay's session methods. The phone names sessions only; the computer works out every
// folder and which sessions are busy, so no `cwd` and no `live` list is ever sent.
import { z } from 'zod';
import {
  ForkCompareSchema,
  ForkCreateResultSchema,
  ForkDiffSchema,
  ForkKeepResultSchema,
} from '../../../shared/harness/forks';
import {
  FORK_TITLE_MAX,
  ForkFamilyResultSchema,
} from '../../../shared/harness/remote';
import { turnEndsOf, type ForksApi, type ForksState } from '../ui/forksApi';
import { LostReply, type PageRelay } from './remoteClient';
import { callParsed } from './remoteSources';

/** Git over a big repo (a new worktree, two trees read and written) takes a while. */
const FORK_WORK_TIMEOUT_MS = 90_000;
const COMPARE_TIMEOUT_MS = 45_000;

export const KEEP_LOST = 'Keep may have finished. Check before trying again.';
export const CREATE_LOST =
  'The fork may already exist. Check the forks list before trying again.';

/** Say what a lost reply leaves open, instead of that nothing answered. */
async function lostAs<T>(p: Promise<T>, text: string): Promise<T> {
  try {
    return await p;
  } catch (e) {
    throw e instanceof LostReply ? new Error(text) : e;
  }
}

const OkSchema = z.object({ ok: z.boolean() });

export function phoneForksApi(relay: PageRelay, computerId: string): ForksApi {
  const call = <S extends z.ZodType>(
    method: string,
    sessionId: string,
    schema: S,
    payload?: unknown,
    timeoutMs?: number,
  ) =>
    callParsed(
      relay,
      computerId,
      method,
      {
        sessionId,
        ...(payload !== undefined ? { payload } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      },
      schema,
    );

  const list = async (sessionId: string): Promise<ForksState> => {
    const r = await call('forkList', sessionId, ForkFamilyResultSchema);
    // The computer's times, moved to this phone's clock.
    const skew = Date.now() - r.now;
    return {
      records: r.records,
      ...(r.omitted !== undefined ? { omitted: r.omitted } : {}),
      live: r.live.map((l) =>
        l.lastTurnEndedAt !== undefined
          ? { ...l, lastTurnEndedAt: l.lastTurnEndedAt + skew }
          : l,
      ),
      seen: {
        since: r.seen.since + skew,
        seen: Object.fromEntries(
          Object.entries(r.seen.seen).map(([id, at]) => [id, at + skew]),
        ),
      },
    };
  };

  return {
    resolvesFolders: true,
    list,
    create: (p) =>
      lostAs(
        call(
          'forkCreate',
          p.sessionId,
          ForkCreateResultSchema,
          { turn: p.turn, title: p.title.slice(0, FORK_TITLE_MAX) },
          FORK_WORK_TIMEOUT_MS,
        ),
        CREATE_LOST,
      ),
    compare: ({ a, b }) =>
      call(
        'forkCompare',
        a.sessionId,
        ForkCompareSchema,
        { other: b.sessionId },
        COMPARE_TIMEOUT_MS,
      ),
    diff: ({ a, b }) =>
      call(
        'forkDiff',
        a.sessionId,
        ForkDiffSchema,
        { other: b.sessionId },
        COMPARE_TIMEOUT_MS,
      ),
    keep: ({ keep, other }) =>
      lostAs(
        call(
          'forkKeep',
          keep.sessionId,
          ForkKeepResultSchema,
          { other: other.sessionId },
          FORK_WORK_TIMEOUT_MS,
        ),
        KEEP_LOST,
      ),
    turnEnds: async (sessionId) => turnEndsOf((await list(sessionId)).live),
    markSeen(sessionId) {
      call('forkSeen', sessionId, OkSchema).catch((e: unknown) => {
        console.warn('remote: marking a fork seen failed', e);
      });
    },
  };
}
