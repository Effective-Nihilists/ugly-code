import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFolderService } from '../../../client/harness/index/folderService';
import type { ScanResult } from '../../../client/harness/index/folderScan';

let home: string;
let stateDir: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'folder-svc-'));
  stateDir = join(home, '.ugly-code');
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const result = (paths: string[]): ScanResult => ({
  repos: paths.map((p, i) => ({
    path: p,
    name: p.split('/').pop() ?? p,
    mtime: i,
  })),
  timedOut: false,
  capped: false,
});

describe('folder service', () => {
  it('starts at home when no folder was used, then at the last folder, and falls back when it is gone', async () => {
    const svc = createFolderService({
      home,
      stateDir,
      sessions: () => Promise.resolve([]),
    });
    expect(await svc.pickerStart()).toEqual({ home, start: home });

    await mkdir(join(home, 'proj'));
    expect(await svc.setLastFolder(join(home, 'proj'))).toEqual({ ok: true });
    // A fresh service reads it back from disk.
    const again = createFolderService({
      home,
      stateDir,
      sessions: () => Promise.resolve([]),
    });
    expect((await again.pickerStart()).start).toBe(join(home, 'proj'));

    await rm(join(home, 'proj'), { recursive: true });
    expect((await again.pickerStart()).start).toBe(home);
    expect(await again.setLastFolder('relative')).toEqual({ ok: false });
  });

  it('remembers the Claude / Codex pick with the folder', async () => {
    const svc = createFolderService({
      home,
      stateDir,
      sessions: () => Promise.resolve([]),
    });
    expect((await svc.pickerStart()).harness).toBeUndefined();
    await mkdir(join(home, 'proj'));
    await svc.setLastFolder(join(home, 'proj'), 'codex');
    const again = createFolderService({
      home,
      stateDir,
      sessions: () => Promise.resolve([]),
    });
    expect(await again.pickerStart()).toEqual({
      home,
      start: join(home, 'proj'),
      harness: 'codex',
    });
    // A folder saved without a pick keeps the last pick.
    await again.setLastFolder(home);
    expect((await again.pickerStart()).harness).toBe('codex');
    const raw: unknown = JSON.parse(
      await readFile(join(stateDir, 'new-session.json'), 'utf8'),
    );
    expect(raw).toMatchObject({ lastFolder: home, harness: 'codex' });
  });

  it('ignores a malformed state file', async () => {
    await mkdir(stateDir, { recursive: true });
    await writeFile(join(stateDir, 'new-session.json'), '{"lastFolder": 42}');
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const svc = createFolderService({
      home,
      stateDir,
      sessions: () => Promise.resolve([]),
    });
    expect((await svc.pickerStart()).start).toBe(home);
    err.mockRestore();
  });

  it('scans once, serves the cache instantly, and ranks session folders first', async () => {
    const scan = vi.fn(() => Promise.resolve(result(['/w/a', '/w/b'])));
    let t = 1000;
    const svc = createFolderService({
      home,
      stateDir,
      scan,
      now: () => t,
      sessions: () => Promise.resolve([{ cwd: '/w/a', lastActive: 5 }]),
    });
    const first = await svc.findRepos();
    expect(first.repos.map((r) => r.path)).toEqual(['/w/a', '/w/b']);
    expect(first.refreshing).toBe(false);
    expect(scan).toHaveBeenCalledTimes(1);

    await svc.findRepos();
    expect(scan).toHaveBeenCalledTimes(1);

    // Stale: answers from cache and rescans in the background.
    t += 61_000;
    scan.mockImplementation(() =>
      Promise.resolve(result(['/w/a', '/w/b', '/w/c'])),
    );
    const stale = await svc.findRepos();
    expect(stale.refreshing).toBe(true);
    expect(stale.repos).toHaveLength(2);
    await svc.idle();
    expect((await svc.findRepos()).repos).toHaveLength(3);

    // The scan survives a restart via the disk cache.
    const cold = createFolderService({
      home,
      stateDir,
      scan: vi.fn(),
      now: () => t,
      sessions: () => Promise.resolve([]),
    });
    expect((await cold.findRepos()).repos).toHaveLength(3);
    const saved = JSON.parse(
      await readFile(join(stateDir, 'new-session.json'), 'utf8'),
    ) as { scan: { repos: unknown[] } };
    expect(saved.scan.repos).toHaveLength(3);
  });
});
