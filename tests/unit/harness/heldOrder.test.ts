import { describe, expect, it } from 'vitest';
import { holdOrder } from '../../../client/harness/ui/heldOrder';

const r = (id: string) => ({ sessionId: id });

describe('holdOrder', () => {
  it('keeps the shown order while held, so rows do not jump under the pointer', () => {
    const shown = ['a', 'b', 'c'];
    // c had activity and would sort to the top.
    const next = [r('c'), r('a'), r('b')];
    expect(holdOrder(shown, next).map((x) => x.sessionId)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });
  it('adds new rows at the end and drops removed ones', () => {
    expect(
      holdOrder(['a', 'b', 'c'], [r('d'), r('c'), r('a')]).map(
        (x) => x.sessionId,
      ),
    ).toEqual(['a', 'c', 'd']);
  });
  it('returns the fresh rows, not the old objects', () => {
    const fresh = { sessionId: 'a', v: 2 };
    expect(holdOrder(['a'], [fresh])[0]).toBe(fresh);
  });
  it('with nothing shown yet, is the given order', () => {
    expect(holdOrder(null, [r('b'), r('a')]).map((x) => x.sessionId)).toEqual([
      'b',
      'a',
    ]);
  });
});
