import { describe, expect, it } from 'vitest';
import { PresenceTracker } from '../../../client/harness/proxy/presence';
import {
  createNotifyPolicy,
  type ForkPresence,
  type LivePresence,
} from '../../../client/harness/remote/notifyPolicy';

const waiting = (over: Partial<LivePresence> = {}): LivePresence => ({
  sessionId: 's1',
  pending: 1,
  needsYouSince: 0,
  ...over,
});

describe('notify policy', () => {
  it('pushes once, 15 s after a question when nobody looked', () => {
    const p = createNotifyPolicy();
    expect(p.decide(14_999, [waiting()])).toEqual([]);
    expect(p.decide(15_000, [waiting()])).toEqual(['s1']);
    expect(p.decide(60_000, [waiting()])).toEqual([]);
  });

  it('never pushes while someone is looking', () => {
    const p = createNotifyPolicy();
    expect(
      p.decide(100_000, [waiting({ lookingNow: true, lastLookedAt: 100_000 })]),
    ).toEqual([]);
  });

  it('a look restarts the wait', () => {
    const p = createNotifyPolicy();
    expect(p.decide(20_000, [waiting({ lastLookedAt: 10_000 })])).toEqual([]);
    expect(p.decide(25_000, [waiting({ lastLookedAt: 10_000 })])).toEqual([
      's1',
    ]);
  });

  it('a new episode within the cooldown waits for it', () => {
    const p = createNotifyPolicy();
    expect(p.decide(15_000, [waiting()])).toEqual(['s1']);
    expect(
      p.decide(20_000, [waiting({ pending: 0, needsYouSince: undefined })]),
    ).toEqual([]);
    expect(p.decide(40_000, [waiting({ needsYouSince: 21_000 })])).toEqual([]);
    expect(p.decide(75_000, [waiting({ needsYouSince: 21_000 })])).toEqual([
      's1',
    ]);
  });

  it('ignores idle and running sessions, and handles several at once', () => {
    const p = createNotifyPolicy();
    const live = [
      waiting({ sessionId: 'a' }),
      { sessionId: 'b', pending: 0 },
      waiting({ sessionId: 'c', needsYouSince: 10_000 }),
    ];
    expect(p.decide(20_000, live)).toEqual(['a']);
    expect(p.decide(25_000, live)).toEqual(['c']);
  });

  it('a Codex session waiting on an approval with no viewer pushes, by its thread id', () => {
    const p = createNotifyPolicy();
    const codex = waiting({
      sessionId: '019b3f2e-0000-7000-8000-codexthread',
      needsYouSince: 1_000,
      lookingNow: false,
    });
    expect(p.decide(15_999, [codex])).toEqual([]);
    expect(p.decide(16_000, [codex])).toEqual([codex.sessionId]);
  });
});

const fork = (over: Partial<ForkPresence> = {}): ForkPresence => ({
  sessionId: 'f1',
  pending: 0,
  state: 'idle',
  forkOf: 'f1',
  lastTurnEndedAt: 10_000,
  ...over,
});

describe('fork finished pushes', () => {
  it('fork done pushes once per turn end', () => {
    const p = createNotifyPolicy();
    expect(p.decideForkDone(5_000, [fork({ state: 'running' })])).toEqual([]);
    expect(p.decideForkDone(24_999, [fork()])).toEqual([]);
    expect(p.decideForkDone(25_000, [fork()])).toEqual(['f1']);
    expect(p.decideForkDone(200_000, [fork()])).toEqual([]);
    // The next turn end pushes again (past the cooldown).
    expect(
      p.decideForkDone(300_000, [fork({ lastTurnEndedAt: 280_000 })]),
    ).toEqual(['f1']);
  });

  it('fork done does not push again after a missed status poll', () => {
    const p = createNotifyPolicy();
    expect(p.decideForkDone(1_000, [])).toEqual([]);
    expect(p.decideForkDone(25_000, [fork()])).toEqual(['f1']);
    expect(p.decideForkDone(30_000, [])).toEqual([]);
    expect(p.decideForkDone(200_000, [fork()])).toEqual([]);
  });

  it('fork done waits out the cooldown', () => {
    const p = createNotifyPolicy();
    expect(p.decideForkDone(1_000, [])).toEqual([]);
    expect(p.decideForkDone(25_000, [fork()])).toEqual(['f1']);
    const again = fork({ lastTurnEndedAt: 30_000 });
    expect(p.decideForkDone(50_000, [again])).toEqual([]);
    expect(p.decideForkDone(85_000, [again])).toEqual(['f1']);
  });

  it('fork done does not push while looking', () => {
    const p = createNotifyPolicy();
    expect(
      p.decideForkDone(5_000, [fork({ state: 'running', lastTurnEndedAt: 1 })]),
    ).toEqual([]);
    expect(p.decideForkDone(100_000, [fork({ lookingNow: true })])).toEqual([]);
    // Looked at after it finished: seen, so no push later either.
    expect(p.decideForkDone(200_000, [fork({ lastLookedAt: 12_000 })])).toEqual(
      [],
    );
    expect(p.decideForkDone(300_000, [fork()])).toEqual([]);
  });

  it('only forks that finished: not sessions, not running or waiting forks', () => {
    const p = createNotifyPolicy();
    expect(p.decideForkDone(1_000, [])).toEqual([]);
    expect(
      p.decideForkDone(100_000, [
        fork({ sessionId: 'plain', forkOf: undefined }),
        fork({ sessionId: 'busy', state: 'running' }),
        fork({ sessionId: 'asks', state: 'needs_you', pending: 1 }),
        fork({ sessionId: 'never', lastTurnEndedAt: undefined }),
      ]),
    ).toEqual([]);
  });

  it('a turn end from before the first check does not push', () => {
    const p = createNotifyPolicy();
    expect(p.decideForkDone(100_000, [fork()])).toEqual([]);
    expect(p.decideForkDone(200_000, [fork()])).toEqual([]);
  });

  it('needs-you push is unchanged by fork pushes', () => {
    const p = createNotifyPolicy();
    const f = fork({ sessionId: 's1', forkOf: 's1' });
    expect(p.decideForkDone(1_000, [f])).toEqual([]);
    expect(p.decideForkDone(25_000, [f])).toEqual(['s1']);
    // A question right after: its own push, not held back by the fork's cooldown.
    expect(p.decide(25_000, [waiting({ needsYouSince: 10_000 })])).toEqual([
      's1',
    ]);
  });
});

describe('fork finished pushes with the real presence tracker', () => {
  const T0 = 1_000_000;
  const END = T0 + 100_000;
  /** Every 5 s for 3 minutes, like the computer link: when it pushed. */
  const run = (
    reports: { at: number; visible: boolean }[],
    seenAt?: number,
  ): number[] => {
    const p = createNotifyPolicy();
    const views = new PresenceTracker();
    const pushed: number[] = [];
    const todo = [...reports];
    for (let now = T0; now <= END + 180_000; now += 1_000) {
      while (todo[0] !== undefined && todo[0].at <= now)
        views.report({ viewerId: 'desk', visible: todo.shift()!.visible }, now);
      if ((now - T0) % 5_000 !== 0) continue;
      const out = p.decideForkDone(now, [
        {
          sessionId: 'f1',
          forkOf: 'f1',
          pending: 0,
          state: now >= END ? 'idle' : 'running',
          ...(now >= END ? { lastTurnEndedAt: END } : {}),
          ...(seenAt !== undefined && now >= seenAt ? { seenAt } : {}),
          ...views.presence(now),
        },
      ]);
      if (out.length > 0) pushed.push(now - END);
    }
    return pushed;
  };

  it('no push when the user saw the end and left 8 s later', () => {
    expect(
      run([
        { at: END - 10_000, visible: true },
        { at: END + 8_000, visible: false },
      ]),
    ).toEqual([]);
  });

  it('pushes when the user left before the end', () => {
    expect(
      run([
        { at: END - 10_000, visible: true },
        { at: END - 2_000, visible: false },
      ]),
    ).toEqual([15_000]);
  });

  it('pushes when the view went quiet before the end, even if it reports hidden later', () => {
    expect(
      run([
        { at: END - 10_000, visible: true },
        { at: END + 60_000, visible: false },
      ]),
    ).toEqual([30_000]);
  });

  it('no push when the fork was marked seen after the end (compare)', () => {
    expect(run([], END + 5_000)).toEqual([]);
    expect(run([], END - 5_000)).toEqual([15_000]);
  });
});
