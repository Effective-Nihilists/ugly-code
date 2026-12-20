import { describe, expect, it } from 'vitest';
import { stuckAfterScroll } from '../../../client/harness/ui/useStickToBottom';

const base = {
  stuck: true,
  gap: 0,
  height: 2000,
  client: 500,
  pinned: { height: 2000, client: 500 },
  userRecent: false,
};

describe('stuckAfterScroll', () => {
  it('at the bottom is stuck', () => {
    expect(stuckAfterScroll({ ...base, stuck: false, gap: 10 })).toBe(true);
  });
  it('content that grew since the last pin keeps it stuck (the gap is new content, not the reader)', () => {
    expect(stuckAfterScroll({ ...base, gap: 400, height: 2400 })).toBe(true);
  });
  it('a view that got shorter keeps it stuck', () => {
    expect(stuckAfterScroll({ ...base, gap: 140, client: 360 })).toBe(true);
  });
  it('the reader scrolling up with nothing else changed lets go', () => {
    expect(stuckAfterScroll({ ...base, gap: 600 })).toBe(false);
  });
  it('a wheel or touch scroll up lets go even while content grows', () => {
    expect(
      stuckAfterScroll({ ...base, gap: 600, height: 2400, userRecent: true }),
    ).toBe(false);
  });
  it('once let go, stays let go until the reader is back at the bottom', () => {
    expect(
      stuckAfterScroll({ ...base, stuck: false, gap: 600, height: 2400 }),
    ).toBe(false);
  });
});
