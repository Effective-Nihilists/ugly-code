import { describe, expect, it, vi } from 'vitest';
import {
  claudeProjectDir,
  claudeSessionPaths,
  pathBytes,
  sessionDiskInfo,
  type ReaddirFn,
  type StatFn,
} from '../../../client/harness/index/sessionDisk';
import {
  deleteSessionGuarded,
  listSessionRows,
  totalsOf,
  type IndexDeps,
} from '../../../client/harness/index/sessionIndex';

const ID = '0a1b2c3d-1111-2222-3333-444455556666';
const HOME = '/Users/a';

/** Fake tree: path -> size (file) or string[] (dir children names). */
function fakeFs(tree: Record<string, number | string[]>, mtimes: Record<string, number> = {}) {
  const stat: StatFn = vi.fn(async (p: string) => {
    const n = tree[p];
    if (n === undefined) return null;
    return Array.isArray(n)
      ? { size: 0, isDirectory: true, mtimeMs: mtimes[p] ?? 0 }
      : { size: n, isDirectory: false, mtimeMs: mtimes[p] ?? 0 };
  });
  const readdir: ReaddirFn = vi.fn(async (p: string) => {
    const n = tree[p];
    return Array.isArray(n) ? n : [];
  });
  return { stat, readdir };
}

describe('claudeProjectDir', () => {
  it('matches the on-disk slug', () => {
    expect(claudeProjectDir('/Users/a', '/Users/a/Documents/GitHub')).toBe(
      '/Users/a/.claude/projects/-Users-a-Documents-GitHub',
    );
    expect(claudeProjectDir('/h', '/x/.worktrees/a_b')).toBe('/h/.claude/projects/-x--worktrees-a-b');
  });
  it('lists the three session paths', () => {
    expect(claudeSessionPaths(HOME, '/r', ID)).toEqual([
      `${HOME}/.claude/projects/-r/${ID}.jsonl`,
      `${HOME}/.claude/projects/-r/${ID}`,
      `${HOME}/.claude/file-history/${ID}`,
    ]);
  });
});

describe('pathBytes', () => {
  it('sizes from stat only', async () => {
    // No read function exists in the API; only stat and readdir are injected.
    const { stat, readdir } = fakeFs({ '/a': ['f', 'g'], '/a/f': 100, '/a/g': 50 });
    expect(await pathBytes('/a', stat, readdir)).toBe(150);
  });
  it('counts a missing path as 0', async () => {
    const { stat, readdir } = fakeFs({});
    expect(await pathBytes('/nope', stat, readdir)).toBe(0);
  });
  it('treats a stat that throws as 0', async () => {
    const stat: StatFn = async () => {
      throw new Error('EACCES');
    };
    expect(await pathBytes('/x', stat, async () => [])).toBe(0);
  });
  it('does not follow a symlink (a link is a non-directory entry)', async () => {
    // lstat reports a symlink to a big dir as a small non-directory.
    const { stat, readdir } = fakeFs({ '/a': ['link'], '/a/link': 12 });
    expect(await pathBytes('/a', stat, readdir)).toBe(12);
    expect(readdir).toHaveBeenCalledTimes(1);
  });
  it('bounds concurrent stat calls', async () => {
    const names = Array.from({ length: 200 }, (_, i) => `f${i}`);
    let inFlight = 0;
    let peak = 0;
    const stat: StatFn = async (p) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight--;
      return p === '/d' ? { size: 0, isDirectory: true, mtimeMs: 0 } : { size: 1, isDirectory: false, mtimeMs: 0 };
    };
    expect(await pathBytes('/d', stat, async () => names)).toBe(200);
    expect(peak).toBeLessThanOrEqual(16);
  });
});

describe('sessionDiskInfo', () => {
  it('sums jsonl, session folder and file-history', async () => {
    const [jsonl, dir, hist] = claudeSessionPaths(HOME, '/r', ID);
    const { stat, readdir } = fakeFs(
      {
        [jsonl]: 1000,
        [dir]: ['sub'],
        [`${dir}/sub`]: ['t'],
        [`${dir}/sub/t`]: 200,
        [hist]: ['h1'],
        [`${hist}/h1`]: 30,
      },
      { [jsonl]: 777 },
    );
    expect(await sessionDiskInfo(HOME, '/r', ID, stat, readdir)).toEqual({ bytes: 1230, mtimeMs: 777 });
  });
  it('does not double count when two paths coincide', async () => {
    const { stat, readdir } = fakeFs({ '/p': 5 });
    const { sumUnique } = await import('../../../client/harness/index/sessionDisk');
    expect(await sumUnique(['/p', '/p', '/p/'], stat, readdir)).toBe(5);
  });
});

function deps(over: Partial<IndexDeps> = {}): IndexDeps {
  return {
    home: HOME,
    listSessions: async () => [],
    stat: async () => null,
    readdir: async () => [],
    runPs: async () => '',
    cwdsOf: async () => new Set<string>(),
    now: () => 1_000_000,
    deleteSdkSession: vi.fn(async () => {}),
    rm: vi.fn(async () => {}),
    pruneRefs: vi.fn(async () => {}),
    ...over,
  };
}

describe('listSessionRows', () => {
  it('maps sdk info to rows with disk bytes', async () => {
    const [jsonl] = claudeSessionPaths(HOME, '/r', ID);
    const d = deps({
      listSessions: async () => [
        { sessionId: ID, summary: 'sum', customTitle: 'Mine', lastModified: 5, cwd: '/r', gitBranch: 'main' },
      ],
      ...fakeFs({ [jsonl]: 42 }),
    });
    const rows = await listSessionRows(d, []);
    expect(rows).toEqual([
      { sessionId: ID, harness: 'claude', title: 'Mine', cwd: '/r', branch: 'main', lastActive: 5, diskBytes: 42, status: 'idle' },
    ]);
  });
  it('marks a session maybeTerminal when a plain claude runs in its folder', async () => {
    const d = deps({
      listSessions: async () => [{ sessionId: ID, summary: 's', lastModified: 5, cwd: '/r' }],
      runPs: async () => '77 1 claude',
      cwdsOf: async (pids) => (pids.includes(77) ? new Set(['/r']) : new Set()),
    });
    expect((await listSessionRows(d, []))[0]).toMatchObject({ status: 'watch_only', maybeTerminal: true });
  });
});

describe('totalsOf', () => {
  const row = (diskBytes: number) => ({
    sessionId: 's', harness: 'claude' as const, title: '', cwd: '', lastActive: 0, diskBytes, status: 'idle' as const,
  });
  it('sums sessions and counts those over 50 MB', () => {
    const mb = 1024 * 1024;
    expect(totalsOf([row(10), row(50 * mb), row(50 * mb + 1), row(80 * mb)])).toEqual({
      claudeBytes: 10 + 50 * mb + 50 * mb + 1 + 80 * mb,
      sessionsOver50MB: 2,
    });
  });
});

describe('deleteSessionGuarded', () => {
  it('rejects ids that are not uuid-like, touching nothing', async () => {
    const d = deps();
    for (const bad of ['../../etc', '', 'abc', `${ID}/..`, 'x'.repeat(65)]) {
      expect(await deleteSessionGuarded(d, bad, '/r', [])).toEqual({ ok: false });
    }
    expect(d.rm).not.toHaveBeenCalled();
    expect(d.deleteSdkSession).not.toHaveBeenCalled();
  });
  it('refuses a live session', async () => {
    const d = deps();
    expect(await deleteSessionGuarded(d, ID, '/r', [ID])).toEqual({ ok: false });
    expect(d.rm).not.toHaveBeenCalled();
  });
  it('refuses a watch_only session (terminal process)', async () => {
    const d = deps({ runPs: async () => `99 1 /usr/local/bin/claude --resume ${ID}` });
    expect(await deleteSessionGuarded(d, ID, '/r', [])).toEqual({ ok: false });
    expect(d.deleteSdkSession).not.toHaveBeenCalled();
  });
  it('deletes the sdk session, the folder and file-history otherwise', async () => {
    const d = deps();
    expect(await deleteSessionGuarded(d, ID, '/r', [])).toEqual({ ok: true });
    expect(d.deleteSdkSession).toHaveBeenCalledWith(ID, '/r');
    const [, dir, hist] = claudeSessionPaths(HOME, '/r', ID);
    expect(vi.mocked(d.rm).mock.calls.map((c) => c[0]).sort()).toEqual([dir, hist].sort());
    expect(d.pruneRefs).toHaveBeenCalledWith('/r', ID);
  });
  it('refuses when a claude with no session id runs in the same folder', async () => {
    const d = deps({ runPs: async () => '77 1 claude -c', cwdsOf: async () => new Set(['/r']) });
    expect(await deleteSessionGuarded(d, ID, '/r', [])).toEqual({ ok: false });
    expect(d.deleteSdkSession).not.toHaveBeenCalled();
  });
});
