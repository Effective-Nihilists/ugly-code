import { describe, expect, it } from 'vitest';
import {
  AiInsertRequestSchema,
  AiNoteRequestSchema,
} from '../../../shared/harness/aiCommentSchemas';

const base = { cwd: '/a', path: '/a/b.ts', beforeLine: 1, expectLine: 'x' };

describe('comment text', () => {
  it('refuses line terminators and controls', () => {
    for (const bad of [
      'a\u2028b',
      'a\u2029b',
      'a\rb',
      'a\u0085b',
      'a\u0000b',
    ]) {
      expect(
        AiInsertRequestSchema.safeParse({ ...base, text: bad }).success,
      ).toBe(false);
      expect(
        AiInsertRequestSchema.safeParse({
          ...base,
          text: 'ok',
          removedQuote: bad,
        }).success,
      ).toBe(false);
      expect(
        AiNoteRequestSchema.safeParse({ path: '/a', body: bad }).success,
      ).toBe(false);
    }
  });
  it('normalises CRLF and keeps tabs', () => {
    const r = AiInsertRequestSchema.safeParse({ ...base, text: 'a\r\nb\tc' });
    expect(r.success && r.data.text).toBe('a\nb\tc');
  });
  it('caps the note body', () => {
    expect(
      AiNoteRequestSchema.safeParse({ path: '/a', body: 'x'.repeat(4001) })
        .success,
    ).toBe(false);
  });
});
