import { describe, expect, it } from 'vitest';
import {
  MAX_CODE_CHARS,
  MAX_CODE_LINES,
  selectionPrompt,
} from '../../../client/harness/ui/askAboutSelection';

describe('selectionPrompt', () => {
  it("fences with the file's language", () => {
    const out = selectionPrompt(
      '/w/repo/src/a.ts',
      3,
      5,
      'const a = 1;\n  const b = 2;\nfoo();',
      'Explain this code.',
    );
    expect(out).toBe(
      [
        'About /w/repo/src/a.ts lines 3-5:',
        '```typescript',
        'const a = 1;',
        '  const b = 2;',
        'foo();',
        '```',
        'Explain this code.',
      ].join('\n'),
    );
  });

  it("single line reads 'line N'", () => {
    const out = selectionPrompt('/w/repo/x.py', 7, 7, 'print(1)', 'Why?');
    expect(out.split('\n')[0]).toBe('About /w/repo/x.py line 7:');
    expect(out).toContain('```python\nprint(1)\n```\nWhy?');
  });

  it('code containing backtick fences uses a longer fence', () => {
    const code = 'const s = `a`;\n```\nnested\n```';
    const out = selectionPrompt('/w/repo/n.md', 1, 4, code, 'q');
    expect(out).toBe(
      ['About /w/repo/n.md lines 1-4:', '````markdown', code, '````', 'q'].join(
        '\n',
      ),
    );
    const longer = selectionPrompt('/w/repo/n.md', 1, 1, 'a ````` b', 'q');
    expect(longer).toContain('``````markdown');
  });

  it('unknown extensions get no language tag', () => {
    expect(selectionPrompt('/w/repo/Makefile', 1, 1, 'all:', 'q')).toContain(
      '\n```\nall:\n```\n',
    );
    expect(selectionPrompt('/w/repo/a.zzz', 1, 1, 'x', 'q')).toContain(
      '\n```\nx\n```\n',
    );
  });

  it('shows the path relative to the session cwd when inside it, absolute otherwise', () => {
    expect(
      selectionPrompt('/w/repo/src/a.ts', 1, 1, 'x', 'q', '/w/repo').split(
        '\n',
      )[0],
    ).toBe('About src/a.ts line 1:');
    expect(
      selectionPrompt('/w/other/a.ts', 1, 1, 'x', 'q', '/w/repo').split(
        '\n',
      )[0],
    ).toBe('About /w/other/a.ts line 1:');
    expect(
      selectionPrompt('/w/repository/a.ts', 1, 1, 'x', 'q', '/w/repo').split(
        '\n',
      )[0],
    ).toBe('About /w/repository/a.ts line 1:');
  });

  it('caps included code at 400 lines and says how many were cut', () => {
    const code = Array.from({ length: 450 }, (_, i) => `l${i + 1}`).join('\n');
    const out = selectionPrompt('/w/r/a.js', 1, 450, code, 'q');
    const lines = out.split('\n');
    expect(lines).toContain('l400');
    expect(lines).not.toContain('l401');
    expect(lines).toContain('(selection truncated, 50 more lines)');
    expect(
      lines.indexOf('(selection truncated, 50 more lines)'),
    ).toBeGreaterThan(lines.lastIndexOf('```'));
    expect(MAX_CODE_LINES).toBe(400);
  });

  it('caps included code at 20,000 characters', () => {
    const code = Array.from({ length: 100 }, () => 'x'.repeat(499)).join('\n');
    const out = selectionPrompt('/w/r/a.js', 1, 100, code, 'q');
    const body = out.split('\n```\n')[0]!;
    expect(body.length).toBeLessThanOrEqual(MAX_CODE_CHARS + 100);
    expect(out).toMatch(/\(selection truncated, \d+ more lines\)/);
  });

  it('keeps small selections verbatim with no truncation note', () => {
    const out = selectionPrompt('/w/r/a.js', 1, 2, '  a\n\tb', 'q');
    expect(out).toContain('\n  a\n\tb\n');
    expect(out).not.toContain('truncated');
  });

  it('notes the cut when a single over-long line is truncated', () => {
    const out = selectionPrompt(
      '/w/r/a.js',
      1,
      1,
      'y'.repeat(MAX_CODE_CHARS + 50),
      'q',
    );
    expect(out).toContain('(selection truncated, 0 more lines)');
    expect(out.split('\n')[2]!.length).toBe(MAX_CODE_CHARS);
  });
});
