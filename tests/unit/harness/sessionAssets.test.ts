import { describe, expect, it } from 'vitest';
import {
  assetKind,
  collectAssets,
} from '../../../client/harness/assets/sessionAssets';
import type { ChatItem } from '../../../shared/harness/types';

function tool(id: string, turn: number, paths: string[]): ChatItem {
  return {
    kind: 'tool',
    id,
    turn,
    name: 'Edit',
    input: {},
    status: 'done',
    paths,
  };
}

describe('assetKind', () => {
  it('maps extensions', () => {
    for (const p of [
      '/a/x.png',
      '/a/x.jpg',
      '/a/x.webp',
      '/a/x.svg',
      '/a/x.JPEG',
      '/a/x.gif',
      '/a/x.avif',
    ])
      expect(assetKind(p)).toBe('image');
    expect(assetKind('/a/x.md')).toBe('markdown');
    expect(assetKind('/a/x.html')).toBe('html');
    expect(assetKind('/a/x.HTM')).toBe('html');
    expect(assetKind('/a/x.csv')).toBe('csv');
    expect(assetKind('/a/x.pdf')).toBe('pdf');
    for (const p of ['/a/x.mp4', '/a/x.mov', '/a/x.webm'])
      expect(assetKind(p)).toBe('video');
    for (const p of [
      '/a/x.mp3',
      '/a/x.WAV',
      '/a/x.ogg',
      '/a/x.m4a',
      '/a/x.flac',
    ])
      expect(assetKind(p)).toBe('audio');
    for (const p of ['/a/x.glb', '/a/x.GLTF'])
      expect(assetKind(p)).toBe('model3d');
    for (const p of ['/a/x.ts', '/a/x.tsx', '/a/x.js', '/a/x.py'])
      expect(assetKind(p)).toBe('code');
    expect(assetKind('/a/x.bin')).toBe('other');
    expect(assetKind('/a/Makefile')).toBe('other');
  });
});

describe('collectAssets', () => {
  it('edit tool paths become edited assets', () => {
    const r = collectAssets([tool('1', 1, ['/repo/a.ts'])], '', '/repo');
    expect(r).toEqual([
      {
        path: '/repo/a.ts',
        kind: 'code',
        change: 'edited',
        insideRepo: true,
        turn: 1,
      },
    ]);
  });

  it('untracked entries in porcelain (??) become new assets even with no tool call', () => {
    const r = collectAssets(
      [tool('1', 3, ['/repo/a.ts'])],
      '?? out.png\n',
      '/repo',
    );
    expect(r).toEqual([
      {
        path: '/repo/out.png',
        kind: 'image',
        change: 'new',
        insideRepo: true,
        turn: 3,
      },
      {
        path: '/repo/a.ts',
        kind: 'code',
        change: 'edited',
        insideRepo: true,
        turn: 3,
      },
    ]);
  });

  it('porcelain-only assets get turn 0 with no items', () => {
    expect(collectAssets([], '?? n.md\n', '/repo')[0]?.turn).toBe(0);
  });

  it('a tool path that is new in porcelain is new', () => {
    const r = collectAssets(
      [tool('1', 2, ['/repo/n.md'])],
      '?? n.md\n',
      '/repo',
    );
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ change: 'new', turn: 2 });
  });

  it('paths outside cwd are kept with insideRepo false, and /repo2 is not inside /repo', () => {
    const r = collectAssets(
      [tool('1', 1, ['/tmp/x.png', '/repo2/y.ts', '/repo/z.ts'])],
      '',
      '/repo',
    );
    const by = Object.fromEntries(r.map((a) => [a.path, a.insideRepo]));
    expect(by).toEqual({
      '/tmp/x.png': false,
      '/repo2/y.ts': false,
      '/repo/z.ts': true,
    });
  });

  it('same path twice keeps the latest turn', () => {
    const r = collectAssets(
      [tool('1', 1, ['/repo/a.ts']), tool('2', 4, ['/repo/a.ts'])],
      '',
      '/repo',
    );
    expect(r).toHaveLength(1);
    expect(r[0]?.turn).toBe(4);
  });

  it('orders newest first, ties keep latest-seen first', () => {
    const r = collectAssets(
      [
        tool('1', 1, ['/repo/a.ts']),
        tool('2', 2, ['/repo/b.ts', '/repo/c.ts']),
      ],
      '',
      '/repo',
    );
    expect(r.map((a) => a.path)).toEqual([
      '/repo/c.ts',
      '/repo/b.ts',
      '/repo/a.ts',
    ]);
  });

  it('turnEnd paths are included', () => {
    const items: ChatItem[] = [
      { kind: 'turnEnd', id: 't', turn: 2, summary: '', paths: ['/repo/a.md'] },
    ];
    expect(collectAssets(items, '', '/repo')[0]).toMatchObject({
      path: '/repo/a.md',
      turn: 2,
    });
  });

  it('parses porcelain: added, modified, rename, delete, quoted', () => {
    const porcelain = [
      'A  added.ts',
      ' M mod.ts',
      'MM both.ts',
      'R  old.ts -> renamed.ts',
      ' D gone.ts',
      'D  gone2.ts',
      '?? "with space.png"',
      '?? sub/dir/f.csv',
    ].join('\n');
    const r = collectAssets([], porcelain, '/repo');
    const by = Object.fromEntries(r.map((a) => [a.path, a.change]));
    expect(by).toEqual({
      '/repo/added.ts': 'new',
      '/repo/mod.ts': 'edited',
      '/repo/both.ts': 'edited',
      '/repo/renamed.ts': 'edited',
      '/repo/with space.png': 'new',
      '/repo/sub/dir/f.csv': 'new',
    });
  });
});
