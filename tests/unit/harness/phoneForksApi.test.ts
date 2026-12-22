import { describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import {
  CREATE_LOST,
  KEEP_LOST,
  phoneForksApi,
} from '../../../client/harness/remote/phoneForksApi';
import {
  LostReply,
  NO_ANSWER,
  type PageRelay,
} from '../../../client/harness/remote/remoteClient';
import {
  openRemoteProxy,
  sendRemoteMessage,
  SEND_LOST,
} from '../../../client/harness/remote/remoteProxy';
import { MALFORMED_REPLY } from '../../../client/harness/remote/remoteSources';
import type { ForkCompare } from '../../../shared/harness/forks';

vi.mock('ugly-app/native', () => ({ native: {}, taskEntryUrl: () => '' }));

const C = 'mbp-abcd1234';
const A = { sessionId: 'root', cwd: '/from/the/phone' };
const B = { sessionId: 'f1', cwd: '/etc' };

interface Call {
  method: string;
  sessionId?: string;
  payload?: unknown;
}

function fakeRelay(reply: (method: string) => unknown): {
  relay: PageRelay;
  calls: Call[];
} {
  const calls: Call[] = [];
  const relay: PageRelay = {
    viewerId: 'v',
    call: ((
      _c: string,
      method: string,
      o: { sessionId?: string; payload?: unknown },
      schema: z.ZodType,
    ) => {
      calls.push({
        method,
        ...(o.sessionId !== undefined ? { sessionId: o.sessionId } : {}),
        ...(o.payload !== undefined ? { payload: o.payload } : {}),
      });
      return Promise.resolve(schema.parse(reply(method)));
    }) as PageRelay['call'],
    onEvent: () => () => undefined,
  };
  return { relay, calls };
}

const side = (sessionId: string) => ({
  sessionId,
  title: sessionId,
  cwd: '/r',
  status: 'active' as const,
  summary: 'Done.',
  files: [
    { path: 'a.ts', abs: '/r/a.ts', added: 2, removed: 1, kind: 'modified' },
  ],
  added: 2,
  removed: 1,
});
const COMPARE = {
  a: { ...side('root'), status: 'source' },
  b: { ...side('f1'), fileCount: 900 },
  baseCommit: 'c',
  changedPaths: 901,
} as ForkCompare;

describe('phoneForksApi', () => {
  it('phone forks api parses compare and refuses bad replies', async () => {
    const good = fakeRelay(() => COMPARE);
    expect(await phoneForksApi(good.relay, C).compare({ a: A, b: B })).toEqual(
      COMPARE,
    );
    for (const bad of [
      null,
      {},
      { ...COMPARE, a: { ...COMPARE.a, files: 'many' } },
    ]) {
      const { relay } = fakeRelay(() => bad);
      await expect(
        phoneForksApi(relay, C).compare({ a: A, b: B }),
      ).rejects.toThrow(MALFORMED_REPLY);
    }
  });

  it('sends session ids only: no folder and no busy list ever leaves the phone', async () => {
    const { relay, calls } = fakeRelay((m) =>
      m === 'forkCompare'
        ? COMPARE
        : m === 'forkDiff'
          ? { text: '', truncated: true }
          : { ok: false, error: 'no' },
    );
    const api = phoneForksApi(relay, C);
    await api.compare({ a: A, b: B });
    expect(await api.diff({ a: A, b: B })).toEqual({
      text: '',
      truncated: true,
    });
    await api.keep({ keep: B, other: A, live: ['root'] });
    await api.create({
      harness: 'claude',
      sessionId: 'root',
      cwd: '/etc',
      turn: 2,
      title: 'x'.repeat(500),
      prompt: 'secret plan',
    });
    expect(calls).toEqual([
      { method: 'forkCompare', sessionId: 'root', payload: { other: 'f1' } },
      { method: 'forkDiff', sessionId: 'root', payload: { other: 'f1' } },
      { method: 'forkKeep', sessionId: 'f1', payload: { other: 'root' } },
      {
        method: 'forkCreate',
        sessionId: 'root',
        payload: { turn: 2, title: 'x'.repeat(200) },
      },
    ]);
  });

  it('a lost reply says the work may have been done; a refusal says itself', async () => {
    const failing = (e: Error): PageRelay => ({
      viewerId: 'v',
      call: () => Promise.reject(e),
      onEvent: () => () => undefined,
    });
    const make = {
      harness: 'claude' as const,
      sessionId: 'root',
      cwd: '',
      turn: 1,
      title: 'x',
    };
    const keep = { keep: B, other: A, live: [] };
    const send = (relay: PageRelay): Promise<unknown> =>
      openRemoteProxy({
        relay,
        computerId: C,
        sessionId: 'f1',
        onGap: () => undefined,
      }).send('hi');
    const lost = failing(new LostReply(NO_ANSWER));
    await expect(phoneForksApi(lost, C).keep(keep)).rejects.toThrow(KEEP_LOST);
    await expect(phoneForksApi(lost, C).create(make)).rejects.toThrow(
      CREATE_LOST,
    );
    // Losing discovery is safe to retry. Losing the acknowledgement
    // once the phone has selected a link is ambiguous.
    await expect(send(lost)).rejects.toThrow('not sent');
    await expect(
      sendRemoteMessage(lost, C, 'f1', 'hi', 'run-0001'),
    ).rejects.toThrow(SEND_LOST);
    const refused = failing(new Error('Too many requests.'));
    await expect(phoneForksApi(refused, C).keep(keep)).rejects.toThrow(
      'Too many requests.',
    );
    await expect(phoneForksApi(refused, C).create(make)).rejects.toThrow(
      'Too many requests.',
    );
    await expect(send(refused)).rejects.toThrow('Too many requests.');
  });

  it('times from the computer are moved to the phone’s clock', async () => {
    const ahead = Date.now() + 3_600_000;
    const { relay } = fakeRelay(() => ({
      records: [],
      live: [
        {
          sessionId: 'f1',
          state: 'idle',
          pending: 0,
          lastTurnEndedAt: ahead - 1000,
        },
      ],
      seen: { since: ahead - 5000, seen: { f1: ahead - 2000 } },
      now: ahead,
    }));
    const s = await phoneForksApi(relay, C).list('root');
    const now = Date.now();
    const near = (t: number | undefined, ago: number): void => {
      expect(Math.abs((t ?? 0) - (now - ago))).toBeLessThan(500);
    };
    near(s.live[0]?.lastTurnEndedAt, 1000);
    near(s.seen?.seen['f1'], 2000);
    near(s.seen?.since, 5000);
  });
});
