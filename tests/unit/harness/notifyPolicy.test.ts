import { describe, expect, it } from 'vitest';
import {
  createNotifyPolicy,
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
