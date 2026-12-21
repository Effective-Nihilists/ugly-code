// What the forks UI (the pill, the popup, compare) asks of the computer that runs the
// sessions. The desktop answers from its own index task and proxies; the phone's
// version (../remote/phoneForksApi.ts) goes over the relay.
import type { z } from 'zod';
import type {
  ForkCompare,
  ForkCreatePayloadSchema,
  ForkCreateResult,
  ForkDiff,
  ForkKeepResult,
  ForkRecord,
} from '../../../shared/harness/forks';
import {
  compareForks,
  createFork,
  diffForks,
  keepFork,
  listForks,
} from '../index/indexClient';
import { liveProxyStatuses } from '../proxy/proxyClient';
import type { LiveStatus } from './homeModel';
import type { SeenState } from './sessionMarks';
import { markSessionSeen } from './useSeen';

/** One side of a comparison. */
export interface SideRef {
  sessionId: string;
  cwd: string;
}

export interface ForksState {
  records: ForkRecord[];
  live: LiveStatus[];
  /** Older forks a phone's reply had no room for. */
  omitted?: number;
  /** When sessions were last looked at; absent on the desktop, which has its own store. */
  seen?: SeenState;
}

export interface ForksApi {
  /**
   * True on the phone: the computer works out every folder from the session ids, so
   * the `cwd`s below are not sent.
   */
  readonly resolvesFolders: boolean;
  /** Fork records (at least this session's family) and the live statuses. */
  list(sessionId: string): Promise<ForksState>;
  create(p: z.input<typeof ForkCreatePayloadSchema>): Promise<ForkCreateResult>;
  compare(p: {
    a: SideRef;
    b: SideRef;
  }): Promise<ForkCompare | { error: string }>;
  diff(p: { a: SideRef; b: SideRef }): Promise<ForkDiff | { error: string }>;
  /** `live`: the busy session ids (the phone's computer works them out again itself). */
  keep(p: {
    keep: SideRef;
    other: SideRef;
    live: string[];
  }): Promise<ForkKeepResult>;
  /** When each live session of this one's family last ended a turn. */
  turnEnds(sessionId: string): Promise<ReadonlyMap<string, number>>;
  /** Someone looked at this fork. */
  markSeen(sessionId: string, at: number): void;
}

/** Last turn end per live session that has one. */
export function turnEndsOf(live: LiveStatus[]): Map<string, number> {
  return new Map(
    live.flatMap((s) =>
      s.lastTurnEndedAt !== undefined
        ? [[s.sessionId, s.lastTurnEndedAt] as const]
        : [],
    ),
  );
}

export const desktopForksApi: ForksApi = {
  resolvesFolders: false,
  async list() {
    const [records, live] = await Promise.all([
      listForks(),
      liveProxyStatuses(),
    ]);
    return { records, live };
  },
  create: createFork,
  compare: compareForks,
  diff: diffForks,
  keep: keepFork,
  turnEnds: async () => turnEndsOf(await liveProxyStatuses()),
  markSeen: markSessionSeen,
};
