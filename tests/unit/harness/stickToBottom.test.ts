import { describe, expect, it } from 'vitest';
import { stuckAfterScroll } from '../../../client/harness/ui/useStickToBottom';

// pinnedTop: where we last put scrollTop when pinning to the bottom.
const base = { stuck: true, gap: 0, top: 1500, pinnedTop: 1500 };

describe('stuckAfterScroll', () => {
  it('at the bottom is stuck', () => {
    expect(stuckAfterScroll({ ...base, stuck: false, gap: 10 })).toBe(true);
  });
  it('a late scroll event from our own pin, after content grew, keeps it stuck', () => {
    expect(stuckAfterScroll({ ...base, gap: 400 })).toBe(true);
  });
  it('the reader scrolling up (wheel, drag, fling or a script) lets go', () => {
    expect(stuckAfterScroll({ ...base, gap: 600, top: 900 })).toBe(false);
  });
  it('a long momentum fling with no input event still lets go', () => {
    expect(stuckAfterScroll({ ...base, gap: 300, top: 1200 })).toBe(false);
  });
  it('once let go, stays let go until the reader is back at the bottom', () => {
    expect(stuckAfterScroll({ ...base, stuck: false, gap: 600 })).toBe(false);
  });
});
