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
  markManySeen,
  markSeen,
  readSeen,
  seenPath,
  type SeenFs,
} from '../../../client/harness/index/seen';

const fs: SeenFs = {
  readFile: (p) => readFile(p, 'utf8'),
  writeFile: (p, d) => writeFile(p, d, 'utf8'),
  rename: (a, b) => rename(a, b),
  mkdir: async (p) => {
    await mkdir(p, { recursive: true });
  },
};

let home = '';
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'seen-home-'));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('seen store', () => {
  it('first run writes a v1 file whose `since` is now, with nothing seen yet', async () => {
    expect(await readSeen(fs, home, 5000)).toEqual({ since: 5000, seen: {} });
    expect(JSON.parse(await readFile(seenPath(home), 'utf8'))).toEqual({
      v: 1,
      since: 5000,
      seen: {},
    });
    // `since` is fixed at the first run; a later read keeps it.
    expect(await readSeen(fs, home, 9000)).toEqual({ since: 5000, seen: {} });
  });

  it('marks multiple completions with one write and preserves newer reads', async () => {
    await markSeen(fs, home, 'a', 3000, 1000);
    const write = vi.fn(fs.writeFile);
    await markManySeen(
      { ...fs, writeFile: write },
      home,
      [
        { sessionId: 'a', at: 2000 },
        { sessionId: 'b', at: 2500 },
        { sessionId: 'c', at: 2600 },
      ],
      4000,
    );
    expect(write).toHaveBeenCalledTimes(1);
    expect(await readSeen(fs, home, 5000)).toEqual({
      since: 1000,
      seen: { a: 3000, b: 2500, c: 2600 },
    });
  });

  it('marks sessions seen, keeps the latest time, and leaves no temp files', async () => {
    await readSeen(fs, home, 1000);
    expect(await markSeen(fs, home, 'a-1', 2000, 2000)).toEqual({
      since: 1000,
      seen: { 'a-1': 2000 },
    });
    expect(await markSeen(fs, home, 'b-2', 3000, 3000)).toEqual({
      since: 1000,
      seen: { 'a-1': 2000, 'b-2': 3000 },
    });
    // An older mark (a slow write from another window) never moves it back.
    expect((await markSeen(fs, home, 'a-1', 1500, 3100)).seen['a-1']).toBe(
      2000,
    );
    expect(JSON.parse(await readFile(seenPath(home), 'utf8'))).toEqual({
      v: 1,
      since: 1000,
      seen: { 'a-1': 2000, 'b-2': 3000 },
    });
    expect(await readdir(join(home, '.ugly-code'))).toEqual(['seen.json']);
  });

  it('marking before any read initialises `since` at that time', async () => {
    expect(await markSeen(fs, home, 'a-1', 700, 700)).toEqual({
      since: 700,
      seen: { 'a-1': 700 },
    });
  });

  it('moves a corrupt file to .bak and starts again from now', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await mkdir(join(home, '.ugly-code'), { recursive: true });
    await writeFile(seenPath(home), '{not json');
    expect(await readSeen(fs, home, 4000)).toEqual({ since: 4000, seen: {} });
    expect(await readFile(`${seenPath(home)}.bak`, 'utf8')).toBe('{not json');
    expect(err).toHaveBeenCalled();
    expect(JSON.parse(await readFile(seenPath(home), 'utf8'))).toEqual({
      v: 1,
      since: 4000,
      seen: {},
    });
    err.mockRestore();
  });

  it('a wrong shape or a bad id counts as corrupt', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await mkdir(join(home, '.ugly-code'), { recursive: true });
    await writeFile(
      seenPath(home),
      JSON.stringify({ v: 1, since: 1, seen: { '../x': 2 } }),
    );
    expect(await readSeen(fs, home, 10)).toEqual({ since: 10, seen: {} });
    err.mockRestore();
  });
});
