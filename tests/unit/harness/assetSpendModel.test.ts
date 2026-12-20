import { describe, expect, it } from 'vitest';
import {
  assetBadgeLine,
  assetDetailRows,
  assetSummaryRows,
  generatedAbsolutePaths,
  generatedPaths,
  isGeneratedPath,
  runningLine,
} from '../../../client/harness/ui/assetSpendModel';
import type {
  AssetSpendEntry,
  AssetSpendView,
} from '../../../shared/harness/types';

const entry = (p: Partial<AssetSpendEntry> = {}): AssetSpendEntry => ({
  id: 'e1',
  kind: 'image',
  path: 'assets/chest.jpg',
  costUsd: 0.4,
  estimated: false,
  provider: 'ugly.bot',
  at: 1,
  ok: true,
  ...p,
});
const view = (p: Partial<AssetSpendView> = {}): AssetSpendView => ({
  cap: { kind: 'usd', usd: 5 },
  spentUsd: 0,
  entries: [],
  running: [],
  ...p,
});

describe('assetSpendModel', () => {
  it('badge line with a cap', () => {
    expect(assetBadgeLine(view({ spentUsd: 2.4 }))).toBe('Assets $2.40 of $5');
  });
  it('badge line unlimited', () => {
    expect(
      assetBadgeLine(view({ cap: { kind: 'unlimited' }, spentUsd: 2.4 })),
    ).toBe('Assets $2.40, no cap');
  });
  it('null before any spend with cap unset', () => {
    expect(assetBadgeLine(undefined)).toBeNull();
    expect(assetBadgeLine(view({ cap: { kind: 'unset' } }))).toBeNull();
  });
  it('"Don\'t generate" with no spend shows null', () => {
    expect(assetBadgeLine(view({ cap: { kind: 'off' } }))).toBeNull();
  });
  it('shows a capped session with nothing spent yet', () => {
    expect(assetBadgeLine(view())).toBe('Assets $0 of $5');
  });
  it('estimated rows say about', () => {
    const rows = assetDetailRows(
      view({ entries: [entry({ estimated: true })] }),
    );
    expect(rows).toEqual([
      {
        label: 'Picture · chest.jpg',
        value: 'about $0.40',
        path: 'assets/chest.jpg',
      },
    ]);
  });
  it('failed charged rows say failed', () => {
    const rows = assetDetailRows(
      view({ entries: [entry({ ok: false, path: undefined, costUsd: 0.2 })] }),
    );
    expect(rows).toEqual([{ label: 'Picture', value: 'failed, $0.20' }]);
  });
  it('generatedPaths from entries', () => {
    const s = generatedPaths(
      view({
        entries: [
          entry(),
          entry({ id: 'e2', path: undefined }),
          entry({ id: 'e3', ok: false, path: 'x.png' }),
        ],
      }),
    );
    expect([...s]).toEqual(['assets/chest.jpg']);
    expect(generatedPaths(undefined).size).toBe(0);
  });
  it('generatedPaths uses the full generated list, not only the newest entries', () => {
    // The view keeps the newest 50 entries; older generated files stay tagged.
    const s = generatedPaths(
      view({
        entries: [entry({ id: 'e9', path: 'assets/new.jpg' })],
        generated: ['assets/old.jpg', 'assets/new.jpg'],
      }),
    );
    expect([...s].sort()).toEqual(['assets/new.jpg', 'assets/old.jpg']);
  });
  it('runningLine shows progress', () => {
    const job = {
      id: 'j',
      kind: 'model3d' as const,
      label: 'rock',
      startedAt: 1,
    };
    expect(runningLine(view({ running: [{ ...job, progress: 0.4 }] }))).toBe(
      'Generating 3D model, 40%',
    );
    expect(runningLine(view({ running: [job] }))).toBe('Generating 3D model');
    expect(runningLine(view())).toBeNull();
    expect(runningLine(undefined)).toBeNull();
  });
  it('summary rows state the limit and the settled spend', () => {
    expect(assetSummaryRows(view({ spentUsd: 0.4 }))).toEqual([
      { label: 'Limit', value: '$5' },
      { label: 'Spent', value: '$0.40' },
    ]);
    expect(
      assetSummaryRows(view({ cap: { kind: 'unlimited' } }))[0]?.value,
    ).toBe('No cap');
    expect(assetSummaryRows(view({ cap: { kind: 'off' } }))[0]?.value).toBe(
      'Off',
    );
  });

  describe('matching generated files to rail paths', () => {
    const gen = (paths: string[], cwd: string): Set<string> =>
      generatedAbsolutePaths(
        view({ entries: paths.map((p, i) => entry({ id: `e${i}`, path: p })) }),
        cwd,
      );
    it('a relative entry matches the absolute rail path', () => {
      const g = gen(['assets/chest.jpg'], '/w/pixel');
      expect(isGeneratedPath(g, '/w/pixel/assets/chest.jpg')).toBe(true);
    });
    it('an absolute entry matches, with ./ and .. and double slashes normalised', () => {
      const g = gen(['/w/pixel/./assets//x/../chest.jpg'], '/w/pixel');
      expect(isGeneratedPath(g, '/w/pixel/assets/chest.jpg')).toBe(true);
    });
    it('/private/tmp and /tmp spell the same file', () => {
      expect(
        isGeneratedPath(gen(['a.jpg'], '/private/tmp/p'), '/tmp/p/a.jpg'),
      ).toBe(true);
      expect(
        isGeneratedPath(
          gen(['/tmp/p/a.jpg'], '/tmp/p'),
          '/private/tmp/p/a.jpg',
        ),
      ).toBe(true);
    });
    it('multi-repo: rail paths rooted at each repo match only their own file', () => {
      const g = gen(['/w/mono/web/img/a.jpg', 'app/img/b.jpg'], '/w/mono');
      expect(isGeneratedPath(g, '/w/mono/web/img/a.jpg')).toBe(true);
      expect(isGeneratedPath(g, '/w/mono/app/img/b.jpg')).toBe(true);
      expect(isGeneratedPath(g, '/w/mono/app/img/a.jpg')).toBe(false);
    });
    it('a path that only shares a suffix does not match', () => {
      const g = gen(['assets/chest.jpg'], '/w/pixel');
      expect(isGeneratedPath(g, '/w/other/assets/chest.jpg')).toBe(false);
      expect(isGeneratedPath(g, '/w/pixel/old/assets/chest.jpg')).toBe(false);
      expect(isGeneratedPath(g, '/w/pixel/assets/chest.jpg.bak')).toBe(false);
    });
  });
});
