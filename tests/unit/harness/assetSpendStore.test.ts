import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  loadSpend,
  saveSpend,
  spendPath,
  type SpendFile,
} from '../../../client/harness/assetTools/spendStore';
import { formatUsd } from '../../../client/harness/assetTools/prices';

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'spend-'));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const sample: SpendFile = {
  version: 1,
  sessionId: 's1',
  cap: { kind: 'usd', usd: 5 },
  entries: [
    {
      id: 'e1',
      kind: 'image',
      costUsd: 0.4,
      estimated: true,
      provider: 'x',
      at: 1,
      ok: true,
    },
  ],
  written: ['/a/b.png'],
};

describe('spend store', () => {
  it('round-trips a spend file', async () => {
    await saveSpend(sample, home);
    expect(await loadSpend('s1', home)).toEqual({ ok: true, file: sample });
    expect(await readdir(join(home, '.ugly-code', 'asset-spend'))).toEqual([
      's1.json',
    ]);
  });

  it('missing file gives cap unset', async () => {
    const r = await loadSpend('nope', home);
    expect(r.ok).toBe(true);
    expect(r.file.cap).toEqual({ kind: 'unset' });
    expect(r.file.entries).toEqual([]);
  });

  it('a corrupt spend file is left alone and turns generation off', async () => {
    const p = spendPath('s1', home);
    await mkdir(join(home, '.ugly-code', 'asset-spend'), { recursive: true });
    await writeFile(p, '{not json');
    const r = await loadSpend('s1', home);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toContain(p);
      expect(r.message).toContain('asset generation is off for this session');
      expect(r.message).not.toMatch(/\u2014/);
    }
    expect(r.file.cap).toEqual({ kind: 'off' });
    expect(await readdir(join(home, '.ugly-code', 'asset-spend'))).toEqual([
      's1.json',
    ]);
    expect(await readFile(p, 'utf8')).toBe('{not json');
  });

  it('a newer version is not replaced', async () => {
    const p = spendPath('s1', home);
    await mkdir(join(home, '.ugly-code', 'asset-spend'), { recursive: true });
    const text = JSON.stringify({ ...sample, version: 2 });
    await writeFile(p, text);
    const r = await loadSpend('s1', home);
    expect(r.ok).toBe(false);
    expect(await readFile(p, 'utf8')).toBe(text);
  });

  it('a file for another session id is not replaced', async () => {
    const p = spendPath('s1', home);
    await mkdir(join(home, '.ugly-code', 'asset-spend'), { recursive: true });
    await writeFile(p, JSON.stringify({ ...sample, sessionId: 'other' }));
    const r = await loadSpend('s1', home);
    expect(r.ok).toBe(false);
    expect(r.file.sessionId).toBe('s1');
    expect(await readdir(join(home, '.ugly-code', 'asset-spend'))).toEqual([
      's1.json',
    ]);
  });

  it('a read error other than a missing file names its code', async () => {
    const p = spendPath('s1', home);
    // A directory where the file should be: EISDIR, not ENOENT.
    await mkdir(p, { recursive: true });
    const r = await loadSpend('s1', home);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain('EISDIR');
  });
});

describe('formatUsd', () => {
  it('formats', () => {
    expect(formatUsd(5)).toBe('$5');
    expect(formatUsd(4.6)).toBe('$4.60');
    expect(formatUsd(0.004)).toBe('$0.01');
    expect(formatUsd(0)).toBe('$0');
  });
});
