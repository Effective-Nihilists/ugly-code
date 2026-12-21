import { describe, expect, it } from 'vitest';
import { restoredText } from '../../../client/harness/ui/undoFlow';

describe('restoredText', () => {
  it('names what came back and what was left alone', () => {
    expect(restoredText({ restored: ['a'], deleted: ['b'], skipped: [] })).toBe(
      'I restored files an undo had replaced: a, b.',
    );
    const skipped = [{ path: 'c', reason: 'file-in-the-way' as const }];
    expect(restoredText({ restored: ['a'], deleted: [], skipped })).toBe(
      'I restored files an undo had replaced: a. These were not restored: c.',
    );
    expect(restoredText({ restored: [], deleted: [], skipped })).toBe(
      'I tried to restore files an undo had replaced. These were not restored: c.',
    );
    expect(restoredText({ restored: [], deleted: [], skipped: [] })).toBe(
      'I restored files an undo had replaced: they were already as they were then.',
    );
  });
});
