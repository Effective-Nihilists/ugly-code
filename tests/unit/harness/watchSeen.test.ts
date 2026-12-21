import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchSeen } from '../../../client/harness/ui/watchSeen';

function setup(visible = true) {
  let looking = visible;
  let cb: () => void = () => undefined;
  const ends = new Map<string, number>();
  const marks: [string, number][] = [];
  const stop = watchSeen({
    ids: ['f1'],
    looking: {
      now: () => looking,
      subscribe: (f) => {
        cb = f;
        return () => undefined;
      },
    },
    turnEnds: async () => ends,
    mark: (id, at) => marks.push([id, at]),
  });
  return {
    ends,
    marks,
    stop,
    look(v: boolean) {
      looking = v;
      cb();
    },
  };
}

describe('compare marks its forks seen', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('on open, and again when a side finishes while watched, once per end', async () => {
    const h = setup();
    expect(h.marks).toEqual([['f1', 0]]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(h.marks).toHaveLength(1);
    h.ends.set('f1', 21_000);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(h.marks).toEqual([
      ['f1', 0],
      ['f1', 25_000],
    ]);
    h.stop();
  });

  it('marks when the user looks away or leaves the page', async () => {
    const h = setup();
    await vi.advanceTimersByTimeAsync(3_000);
    h.look(false);
    expect(h.marks.at(-1)).toEqual(['f1', 3_000]);
    await vi.advanceTimersByTimeAsync(4_000);
    h.look(true);
    await vi.advanceTimersByTimeAsync(2_000);
    h.stop();
    expect(h.marks.at(-1)).toEqual(['f1', 9_000]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.marks).toHaveLength(4);
  });

  it('never while nobody is watching', async () => {
    const h = setup(false);
    h.ends.set('f1', 1_000);
    await vi.advanceTimersByTimeAsync(60_000);
    h.stop();
    expect(h.marks).toEqual([]);
  });
});
