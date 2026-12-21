import {
  mkdtemp,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FavoritesFs } from '../../../client/harness/index/favorites';
import {
  applyTitles,
  NOT_SAVED_YET,
  readTitles,
  renameSessionTo,
  setTitle,
  titlesPath,
} from '../../../client/harness/index/sessionTitles';
import type { SessionRow } from '../../../shared/harness/types';

const fs: FavoritesFs = {
  readFile: (p) => readFile(p, 'utf8'),
  writeFile: (p, d) => writeFile(p, d, 'utf8'),
  rename: (a, b) => rename(a, b),
  mkdir: async (p) => {
    await mkdir(p, { recursive: true });
  },
};
const row = (
  sessionId: string,
  harness: SessionRow['harness'],
): SessionRow => ({
  sessionId,
  harness,
  title: `first words of ${sessionId}`,
  cwd: '/w',
  lastActive: 1,
  diskBytes: 1,
  status: 'not_running',
});

let home = '';
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'titles-home-'));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('session names', () => {
  it('a Claude session is named by Claude, not in our file', async () => {
    const renameClaude = vi.fn(async () => undefined);
    const d = {
      rows: async () => [row('c-1', 'claude')],
      renameClaude,
      fs,
      home,
    };
    expect(await renameSessionTo(d, 'c-1', '  Login \n fix ')).toBe(
      'Login fix',
    );
    expect(renameClaude).toHaveBeenCalledWith('c-1', 'Login fix');
    expect(await readTitles(fs, home)).toEqual({});
  });

  it('a Codex session is named in ~/.ugly-code/titles.json, and its row shows it', async () => {
    const renameClaude = vi.fn(async () => undefined);
    const rows = [row('x-1', 'codex'), row('x-2', 'codex')];
    const d = { rows: async () => rows, renameClaude, fs, home };
    await renameSessionTo(d, 'x-1', 'Payments');
    expect(renameClaude).not.toHaveBeenCalled();
    expect(
      applyTitles(rows, await readTitles(fs, home)).map((r) => r.title),
    ).toEqual(['Payments', 'first words of x-2']);
    await setTitle(fs, home, 'x-1', null);
    expect(await readTitles(fs, home)).toEqual({});
  });

  it('refuses an empty name and a session that is not on disk yet', async () => {
    const d = {
      rows: async () => [row('c-1', 'claude')],
      renameClaude: async () => undefined,
      fs,
      home,
    };
    await expect(renameSessionTo(d, 'c-1', '  ')).rejects.toThrow(
      'Type a name',
    );
    await expect(renameSessionTo(d, 'new', 'A')).rejects.toThrow(NOT_SAVED_YET);
  });

  it('renames at the same time are all kept', async () => {
    await Promise.all(
      ['a', 'b', 'c', 'd'].map((id) => setTitle(fs, home, id, id)),
    );
    expect(await readTitles(fs, home)).toEqual({
      a: 'a',
      b: 'b',
      c: 'c',
      d: 'd',
    });
  });

  it('a corrupt file is moved to .bak', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await mkdir(join(home, '.ugly-code'));
    await writeFile(titlesPath(home), '{no');
    expect(await readTitles(fs, home)).toEqual({});
    expect(await readFile(`${titlesPath(home)}.bak`, 'utf8')).toBe('{no');
    err.mockRestore();
  });
});
