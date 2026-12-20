import { describe, expect, it } from 'vitest';
import { createInsertedRecord } from '../../../client/harness/index/aiInserted';

describe('inserted record', () => {
  it('has matches by path and collapsed body', () => {
    const r = createInsertedRecord();
    r.note('/a/b.ts', 'why   is this\nhere', 1);
    expect(r.has('/a/b.ts', 'why is this here')).toBe(true);
    expect(r.has('/a/c.ts', 'why is this here')).toBe(false);
    expect(r.has('/a/b.ts', 'other')).toBe(false);
  });
  it('oldest entries drop past max', () => {
    const r = createInsertedRecord(2);
    r.note('/a', 'one', 1);
    r.note('/a', 'two', 2);
    r.note('/a', 'three', 3);
    expect(r.has('/a', 'one')).toBe(false);
    expect(r.has('/a', 'two')).toBe(true);
    expect(r.has('/a', 'three')).toBe(true);
  });
});
