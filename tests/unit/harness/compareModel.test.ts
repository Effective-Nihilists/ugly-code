import { describe, expect, it } from 'vitest';
import {
  busyIds,
  cwdFor,
  keepBlockedReason,
  keepBody,
  keepCount,
  keepTitle,
  keptFolder,
  mainFolderOf,
  previewable,
  restFiles,
  sideMark,
  keptText,
  statsLine,
} from '../../../client/harness/ui/compareModel';
import type { LiveStatus } from '../../../client/harness/ui/homeModel';
import type {
  ForkFile,
  ForkRecord,
  ForkSide,
} from '../../../shared/harness/forks';

const file = (path: string, over: Partial<ForkFile> = {}): ForkFile => ({
  path,
  abs: `/w/app/${path}`,
  added: 1,
  removed: 0,
  kind: 'modified',
  ...over,
});

const side = (over: Partial<ForkSide> = {}): ForkSide => ({
  sessionId: 's',
  title: 'T',
  cwd: '/w/app',
  status: 'active',
  summary: '',
  files: [],
  added: 0,
  removed: 0,
  ...over,
});

const live = (over: Partial<LiveStatus> = {}): LiveStatus => ({
  sessionId: 'x',
  state: 'idle',
  pending: 0,
  ...over,
});

const rec = (over: Partial<ForkRecord> = {}): ForkRecord => ({
  forkId: 'f1',
  harness: 'claude',
  sourceSessionId: 'root',
  rootSessionId: 'root',
  sourceTurn: 1,
  repoRoot: '/w/app',
  sourceCwd: '/w/app/web',
  cwd: '/Users/me/.ugly-code/forks/f1/web',
  worktree: '/Users/me/.ugly-code/forks/f1',
  baseCommit: 'abc',
  baseIsTurnEnd: true,
  title: 'F1',
  createdAt: 1,
  status: 'active',
  ...over,
});

describe('keepBlockedReason', () => {
  it('allows Keep when both sides are idle or have no proxy', () => {
    expect(keepBlockedReason(undefined, undefined)).toBeNull();
    expect(keepBlockedReason(live(), live())).toBeNull();
  });
  it('waits while either side works, waits on you, or runs sub-agents', () => {
    const wait = 'Wait for both to finish';
    expect(keepBlockedReason(live({ state: 'running' }), live())).toBe(wait);
    expect(keepBlockedReason(live(), live({ state: 'needs_you' }))).toBe(wait);
    expect(keepBlockedReason(undefined, live({ pending: 1 }))).toBe(wait);
    expect(keepBlockedReason(live({ agents: 2 }), undefined)).toBe(wait);
  });
  it('waits for the original, which works in the folder Keep writes to', () => {
    expect(keepBlockedReason(live(), live(), live())).toBeNull();
    expect(keepBlockedReason(live(), live(), live({ state: 'running' }))).toBe(
      'Wait for the original to finish',
    );
  });
  it('busyIds lists the busy sessions only', () => {
    expect(
      busyIds([
        live({ sessionId: 'a', state: 'running' }),
        live({ sessionId: 'b' }),
        live({ sessionId: 'c', pending: 1 }),
      ]),
    ).toEqual(['a', 'c']);
  });
});

describe('statsLine', () => {
  it('counts files and lines since the fork point', () => {
    expect(
      statsLine(
        side({
          files: [file('a'), file('b'), file('c'), file('d')],
          added: 120,
          removed: 8,
        }),
      ),
    ).toBe('4 files, +120 -8 since the fork point');
    expect(statsLine(side({ files: [file('a')], added: 1 }))).toBe(
      '1 file, +1 -0 since the fork point',
    );
  });
  it('says so when nothing changed', () => {
    expect(statsLine(side())).toBe('No changes since the fork point');
  });
});

describe('previewable', () => {
  it('puts assets first by kind and skips code and deleted files', () => {
    const files = [
      file('src/a.ts'),
      file('docs/README.md'),
      file('page.html'),
      file('shot.png'),
      file('old.png', { kind: 'deleted' }),
      file('clip.mp4'),
      file('spec.pdf'),
      file('logo.SVG'),
    ];
    expect(previewable(files).map((f) => f.path)).toEqual([
      'shot.png',
      'logo.SVG',
      'clip.mp4',
      'docs/README.md',
      'page.html',
      'spec.pdf',
    ]);
    expect(restFiles(files, previewable(files)).map((f) => f.path)).toEqual([
      'src/a.ts',
      'old.png',
    ]);
  });
  it('caps at 12', () => {
    const many = Array.from({ length: 20 }, (_, i) => file(`img${i}.png`));
    expect(previewable(many)).toHaveLength(12);
  });
});

describe('keep copy', () => {
  it('names the side, the file count and what happens to the other', () => {
    expect(keepTitle('A')).toBe('Keep A?');
    const fork = side({ ignored: ['.env', 'out/'], ignoredCount: 4 });
    const plain = side();
    const src = side({ status: 'source' });
    const of = (
      label: 'A' | 'B',
      count: number,
      keep: ForkSide,
      other: ForkSide,
    ) => keepBody({ label, count, keep, other, saves: true });
    expect(of('A', 3, plain, plain)).toBe(
      "The main folder gets A's version of 3 files. B's folder is removed; its files are saved in B's session menu.",
    );
    expect(of('B', 1, plain, src)).toBe(
      "The main folder gets B's version of 1 file. What it had before is saved in B's session menu.",
    );
    expect(of('A', 0, src, fork)).toBe(
      "The main folder stays as it is. B's folder is removed; its files are saved in B's session menu. Files git ignores are not copied and are deleted with the fork's folder: .env, out/ and 2 more.",
    );
    const del = (count: number, deletes: number) =>
      keepBody({
        label: 'A',
        count,
        deletes,
        keep: plain,
        other: src,
        saves: true,
      });
    expect(del(6, 2)).toBe(
      "The main folder gets A's version of 4 files and deletes 2 files there. What it had before is saved in A's session menu.",
    );
    expect(del(1, 1)).toBe(
      "Keep deletes 1 file from the main folder. What it had before is saved in A's session menu.",
    );
    // An older computer removes the folder without saving it: never say it does.
    expect(
      keepBody({
        label: 'A',
        count: 2,
        keep: plain,
        other: plain,
        saves: false,
      }),
    ).toBe(
      "The main folder gets A's version of 2 files. B's folder is removed. You can restore from Undo history.",
    );
  });
  it('counts every path either side changed once', () => {
    expect(
      keepCount(
        side({ files: [file('a'), file('b')] }),
        side({ files: [file('b'), file('c')] }),
      ),
    ).toBe(3);
  });
  it('lists skipped paths and folders that were not removed', () => {
    expect(keptText({ paths: ['vendor/lib'], total: 1, folders: [] })).toBe(
      'Kept. 1 file was left alone: vendor/lib',
    );
    expect(keptText({ paths: ['a', 'b'], total: 3, folders: ['/f/1'] })).toBe(
      'Kept. 3 files were left alone: a, b and 1 more. This folder was not removed, because some files there are saved nowhere else: /f/1',
    );
  });
});

describe('keptFolder', () => {
  const src = side({ sessionId: 'root', status: 'source', cwd: '/w/app/web' });
  const fork = side({
    sessionId: 'f1',
    cwd: '/Users/me/.ugly-code/forks/f1/web',
  });
  it('the source keeps its own folder', () => {
    expect(keptFolder(src, fork, [])).toBe('/w/app/web');
  });
  it('a fork kept over its source opens in the source folder', () => {
    expect(keptFolder(fork, src, [rec()])).toBe('/w/app/web');
  });
  it('a fork kept over another fork opens at its place in the main checkout', () => {
    const f2 = side({ sessionId: 'f2', cwd: '/Users/me/.ugly-code/forks/f2' });
    expect(keptFolder(fork, f2, [rec()])).toBe('/w/app/web');
    expect(mainFolderOf(rec({ cwd: '/Users/me/.ugly-code/forks/f1' }))).toBe(
      '/w/app',
    );
  });
  it('never falls back to a removed worktree', () => {
    const f2 = side({ sessionId: 'f2', cwd: '/Users/me/.ugly-code/forks/f2' });
    // No record for the kept side: the other fork's place in the main checkout.
    expect(
      keptFolder(f2, fork, [rec({ cwd: '/Users/me/.ugly-code/forks/f1' })]),
    ).toBe('/w/app');
  });
  it('locates a side missing from the link', () => {
    expect(cwdFor('f1', [rec()])).toBe('/Users/me/.ugly-code/forks/f1/web');
    expect(cwdFor('f1', [rec({ status: 'kept' })])).toBe('/w/app/web');
    expect(cwdFor('root', [rec()])).toBe('/w/app/web');
    expect(cwdFor('nobody', [rec()])).toBeNull();
  });
});

describe('sideMark', () => {
  it('prefers the record status, then needs you, then working', () => {
    expect(sideMark(side({ status: 'kept' }), live({ state: 'running' }))).toBe(
      'kept',
    );
    expect(sideMark(side(), live({ pending: 1 }))).toBe('needs_you');
    expect(sideMark(side(), live({ state: 'running' }))).toBe('working');
    expect(sideMark(side(), undefined)).toBe('idle');
  });
});
