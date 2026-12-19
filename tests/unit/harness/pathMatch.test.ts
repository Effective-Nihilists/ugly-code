import { describe, expect, it } from 'vitest';
import { findPaths } from '../../../client/harness/assets/pathMatch';

const paths = (t: string): string[] => findPaths(t).map((m) => m.path);

describe('findPaths', () => {
  it('finds relative paths with a slash and bare names with a known extension', () => {
    expect(paths('I changed server/leads/dedupe.ts and dedupe.ts')).toEqual([
      'server/leads/dedupe.ts',
      'dedupe.ts',
    ]);
  });
  it('finds absolute and dot-relative paths, inside backticks and quotes', () => {
    expect(paths('see `/Users/a/proj/out.png`, "./docs/readme.md".')).toEqual([
      '/Users/a/proj/out.png',
      './docs/readme.md',
    ]);
  });
  it('strips trailing punctuation and line numbers', () => {
    expect(paths('look at src/a.ts:42:7. Also src/b.ts,')).toEqual([
      'src/a.ts',
      'src/b.ts',
    ]);
  });
  it('reports offsets covering exactly the path', () => {
    const t = 'x (src/a.ts:3) y';
    const [m] = findPaths(t);
    expect(t.slice(m.start, m.end)).toBe('src/a.ts');
  });
  it('ignores URLs, emails and scoped packages', () => {
    expect(
      paths(
        'https://example.com/a/b.png and www.x.com/a.png and me@x.com/a.ts @scope/pkg/index.js',
      ),
    ).toEqual([]);
  });
  it('ignores method calls and unknown extensions', () => {
    expect(
      paths('call foo.bar() then Math.max and e.g. v1.2.3 and obj.method'),
    ).toEqual([]);
    expect(paths('call utils.ts(')).toEqual([]);
  });
  it('ignores slash words and slash commands', () => {
    expect(paths('and/or w/o 1/2 /compact /review run /clear')).toEqual([]);
  });
  it('ignores bare directories and root', () => {
    expect(paths('in / and in src/ and in /etc')).toEqual([]);
  });
});
