import { describe, expect, it } from 'vitest';
import { shouldApplyReload } from '../../../client/harness/native/reloadDecision';

const base = {
  dirtyNow: false,
  selectedNow: '/w/a.ts',
  requestedPath: '/w/a.ts',
  diskChanged: true,
};

describe('shouldApplyReload', () => {
  it('applies a changed file to a clean buffer', () => {
    expect(shouldApplyReload(base)).toBe('apply');
  });
  it('flags, and never applies, when the buffer became dirty while the check was in flight', () => {
    expect(shouldApplyReload({ ...base, dirtyNow: true })).toBe('flag');
  });
  it('skips a result that arrives after another file was opened', () => {
    expect(shouldApplyReload({ ...base, selectedNow: '/w/b.ts' })).toBe('skip');
    expect(shouldApplyReload({ ...base, selectedNow: null })).toBe('skip');
    expect(
      shouldApplyReload({ ...base, selectedNow: '/w/b.ts', dirtyNow: true }),
    ).toBe('skip');
  });
  it('does nothing when the disk did not change', () => {
    expect(shouldApplyReload({ ...base, diskChanged: false })).toBe('skip');
    expect(
      shouldApplyReload({ ...base, diskChanged: false, dirtyNow: true }),
    ).toBe('skip');
  });
});
