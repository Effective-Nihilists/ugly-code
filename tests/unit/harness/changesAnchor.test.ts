import { describe, expect, it } from 'vitest';
import type { AiScan } from '../../../shared/harness/aiCommentSchemas';
import {
  aiCountFor,
  anchorInWorking,
} from '../../../client/harness/ui/changesAnchor';
import type { DiffFile, DiffLine } from '../../../client/harness/ui/diffModel';

const ctx = (n: number, text: string): DiffLine => ({
  kind: 'ctx',
  oldNo: n,
  newNo: n,
  text,
});
const add = (n: number, text: string): DiffLine => ({
  kind: 'add',
  newNo: n,
  text,
});
const del = (o: number, text: string): DiffLine => ({
  kind: 'del',
  oldNo: o,
  text,
});
const fileOf = (lines: DiffLine[]): DiffFile => ({
  path: 'a.ts',
  added: 0,
  removed: 0,
  binary: false,
  status: 'modified',
  hunks: [{ header: '@@', lines }],
});
const pick = (lines: DiffLine[], from: number, to = from) => ({
  file: fileOf(lines),
  hunk: 0,
  from,
  to,
});

describe('anchorInWorking', () => {
  it('uncommitted scope maps newNo directly', () => {
    const lines = [ctx(1, 'a'), add(2, 'b'), ctx(3, 'c')];
    const r = anchorInWorking(pick(lines, 1), ['a', 'b', 'c']);
    expect(r).toEqual({
      kind: 'ok',
      beforeLine: 2,
      expectLine: 'b',
      rangeLines: 1,
    });
  });

  it('past turn finds the moved line by text', () => {
    const lines = [ctx(1, 'a'), add(2, 'target'), ctx(3, 'c')];
    const working = ['x', 'y', 'a', 'target', 'c'];
    const r = anchorInWorking(pick(lines, 1), working);
    expect(r).toMatchObject({
      kind: 'ok',
      beforeLine: 4,
      expectLine: 'target',
    });
  });

  it('repeated line is chosen by its neighbours', () => {
    const lines = [ctx(2, 'p'), add(3, 'dup'), ctx(4, 'q')];
    // The probe at line 3 misses; 'dup' at 2 (nearest) has wrong neighbours;
    // the one at 7 sits between p and q.
    const working = ['z', 'dup', 'z', 'z', 'z', 'p', 'dup', 'q'];
    const r = anchorInWorking(pick(lines, 1), working);
    expect(r).toMatchObject({ kind: 'ok', beforeLine: 7 });
  });

  it('line gone returns gone', () => {
    const lines = [ctx(1, 'a'), add(2, 'b'), ctx(3, 'c')];
    expect(anchorInWorking(pick(lines, 1), ['a', 'c'])).toEqual({
      kind: 'gone',
    });
  });

  it('strips a trailing CR when comparing', () => {
    const lines = [add(1, 'b')];
    const r = anchorInWorking(pick(lines, 0), ['b\r']);
    expect(r).toMatchObject({ kind: 'ok', beforeLine: 1, expectLine: 'b' });
  });

  it('deleted lines anchor above the next surviving line with the quote', () => {
    const lines = [
      ctx(1, 'a'),
      del(2, '  const cache = new Map()  '),
      del(3, 'more'),
      ctx(4, 'c'),
    ];
    const r = anchorInWorking(pick(lines, 1, 2), ['a', 'c']);
    expect(r).toEqual({
      kind: 'ok',
      beforeLine: 2,
      expectLine: 'c',
      rangeLines: 1,
      removedQuote: 'const cache = new Map()',
    });
  });

  it('deleted lines at the end of a hunk anchor after the last surviving line', () => {
    const lines = [ctx(1, 'a'), ctx(2, 'b'), del(3, 'gone line')];
    const r = anchorInWorking(pick(lines, 2), ['a', 'b']);
    expect(r).toEqual({
      kind: 'ok',
      beforeLine: 3,
      expectLine: '',
      rangeLines: 1,
      removedQuote: 'gone line',
    });
  });

  it('range of three added lines gives rangeLines 3', () => {
    const lines = [ctx(1, 'a'), add(2, 'x'), add(3, 'y'), add(4, 'z')];
    const r = anchorInWorking(pick(lines, 1, 3), ['a', 'x', 'y', 'z']);
    expect(r).toMatchObject({ kind: 'ok', beforeLine: 2, rangeLines: 3 });
  });

  it('a mixed pick uses the first non-del line and no quote', () => {
    const lines = [del(1, 'old'), add(1, 'new'), ctx(2, 'c')];
    const r = anchorInWorking(pick(lines, 0, 1), ['new', 'c']);
    expect(r).toEqual({
      kind: 'ok',
      beforeLine: 1,
      expectLine: 'new',
      rangeLines: 1,
    });
  });
});

describe('aiCountFor', () => {
  const c = (absPath: string) => ({ absPath }) as AiScan['comments'][number];
  const scan = (paths: string[]): AiScan => ({
    comments: paths.map(c),
    truncated: false,
    timedOut: false,
    scannedAt: 0,
    errors: [],
  });
  it('counts only committed paths', () => {
    const s = scan(['/r/a.ts', '/r/a.ts', '/r/b.ts', '/other/a.ts']);
    expect(aiCountFor(['a.ts'], '/r', s)).toBe(2);
    expect(aiCountFor(['a.ts', 'b.ts'], '/r/', s)).toBe(3);
    expect(aiCountFor(['a.ts'], '/r', null)).toBe(0);
  });
});
