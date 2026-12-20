import { mkdtemp, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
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
    expect(await loadSpend('s1', home)).toEqual(sample);
    expect(await readdir(join(home, '.ugly-code', 'asset-spend'))).toEqual([
      's1.json',
    ]);
  });

  it('missing file gives cap unset', async () => {
    const f = await loadSpend('nope', home);
    expect(f.cap).toEqual({ kind: 'unset' });
    expect(f.entries).toEqual([]);
  });

  it('corrupt spend file is set aside', async () => {
    const p = spendPath('s1', home);
    await mkdir(join(home, '.ugly-code', 'asset-spend'), { recursive: true });
    await writeFile(p, '{not json');
    const f = await loadSpend('s1', home);
    expect(f.cap).toEqual({ kind: 'unset' });
    expect(await readdir(join(home, '.ugly-code', 'asset-spend'))).toEqual([
      's1.json.bad',
    ]);
  });

  it('a file for another session id starts fresh', async () => {
    await saveSpend({ ...sample, sessionId: 'other' }, home);
    const p = spendPath('s1', home);
    await writeFile(p, JSON.stringify({ ...sample, sessionId: 'other' }));
    const f = await loadSpend('s1', home);
    expect(f.cap).toEqual({ kind: 'unset' });
    expect(f.sessionId).toBe('s1');
    expect(await readdir(join(home, '.ugly-code', 'asset-spend'))).toContain(
      's1.json.bad',
    );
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
