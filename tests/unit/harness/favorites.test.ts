import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  favoritesPath,
  forgetFavorite,
  readFavorites,
  setFavorite,
  type FavoritesFs,
} from '../../../client/harness/index/favorites';

const fs: FavoritesFs = {
  readFile: (p) => readFile(p, 'utf8'),
  writeFile: (p, d) => writeFile(p, d, 'utf8'),
  rename: (a, b) => rename(a, b),
  mkdir: async (p) => {
    await mkdir(p, { recursive: true });
  },
};

let home = '';
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'fav-home-'));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('favorites store', () => {
  it('reads a missing file as empty', async () => {
    expect(await readFavorites(fs, home)).toEqual([]);
  });

  it('toggles, newest first, and persists in a v1 file with no temp files left', async () => {
    expect(await setFavorite(fs, home, 'a-1', true)).toEqual(['a-1']);
    expect(await setFavorite(fs, home, 'b-2', true)).toEqual(['b-2', 'a-1']);
    expect(await setFavorite(fs, home, 'b-2', true)).toEqual(['b-2', 'a-1']);
    expect(JSON.parse(await readFile(favoritesPath(home), 'utf8'))).toEqual({
      v: 1,
      ids: ['b-2', 'a-1'],
    });
    expect(await setFavorite(fs, home, 'b-2', false)).toEqual(['a-1']);
    expect(await readFavorites(fs, home)).toEqual(['a-1']);
    expect(await readdir(join(home, '.ugly-code'))).toEqual(['favorites.json']);
  });

  it('stars set at the same time (the page and a phone) are all kept', async () => {
    await Promise.all(
      ['a', 'b', 'c'].map((x) => setFavorite(fs, home, x, true)),
    );
    expect((await readFavorites(fs, home)).sort()).toEqual(['a', 'b', 'c']);
  });

  it('moves a corrupt file to .bak and starts empty', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await mkdir(join(home, '.ugly-code'), { recursive: true });
    await writeFile(favoritesPath(home), '{not json');
    expect(await readFavorites(fs, home)).toEqual([]);
    expect(await readFile(`${favoritesPath(home)}.bak`, 'utf8')).toBe(
      '{not json',
    );
    expect(err).toHaveBeenCalled();
    expect(await setFavorite(fs, home, 'c-3', true)).toEqual(['c-3']);
    // The backup is kept, not overwritten.
    expect(await readFile(`${favoritesPath(home)}.bak`, 'utf8')).toBe(
      '{not json',
    );
    err.mockRestore();
  });

  it('a wrong shape counts as corrupt', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await mkdir(join(home, '.ugly-code'), { recursive: true });
    await writeFile(favoritesPath(home), JSON.stringify({ v: 2, ids: ['x'] }));
    expect(await readFavorites(fs, home)).toEqual([]);
    err.mockRestore();
  });

  it('deleting a session drops it from favorites', async () => {
    await setFavorite(fs, home, 'a-1', true);
    await setFavorite(fs, home, 'b-2', true);
    await forgetFavorite(fs, home, 'a-1');
    expect(await readFavorites(fs, home)).toEqual(['b-2']);
    await forgetFavorite(fs, home, 'zz');
    expect(await readFavorites(fs, home)).toEqual(['b-2']);
  });
});
