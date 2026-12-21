import { describe, expect, it, vi } from 'vitest';
import {
  claudeProjectDir,
  claudeSessionPaths,
  projectSlug,
  pathBytes,
  sessionDiskBytes,
  type ReaddirFn,
  type StatFn,
} from '../../../client/harness/index/sessionDisk';
import {
  deleteSessionGuarded,
  lastMessageAt,
  recordedDuration,
  listSessionRows,
  totalsOf,
  type IndexDeps,
} from '../../../client/harness/index/sessionIndex';

const ID = '0a1b2c3d-1111-2222-3333-444455556666';
const HOME = '/Users/a';

/** Fake tree: path -> size (file) or string[] (dir children names). */
function fakeFs(tree: Record<string, number | string[]>) {
  const stat: StatFn = vi.fn(async (p: string) => {
    const n = tree[p];
    if (n === undefined) return null;
    return Array.isArray(n)
      ? { size: 0, isDirectory: true }
      : { size: n, isDirectory: false };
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
    expect(claudeProjectDir('/h', '/x/.worktrees/a_b')).toBe(
      '/h/.claude/projects/-x--worktrees-a-b',
    );
  });
  it('hashes long paths like the CLI: 200 chars, a dash, base-36 of the string hash', () => {
    const long = '/Users/a/' + 'deep/'.repeat(50) + 'repo';
    const slug = projectSlug(long);
    expect(slug.slice(0, 200)).toBe(
      long.replace(/[^A-Za-z0-9]/g, '-').slice(0, 200),
    );
    // Java-style string hash, |h| in base 36 (same as the CLI's).
    let h = 0;
    for (let i = 0; i < long.length; i++)
      h = ((h << 5) - h + long.charCodeAt(i)) | 0;
    expect(slug).toBe(
      `${long.replace(/[^A-Za-z0-9]/g, '-').slice(0, 200)}-${Math.abs(h).toString(36)}`,
    );
    expect(projectSlug('/short/path')).toBe('-short-path');
  });
  it('honours a config dir (CLAUDE_CONFIG_DIR)', () => {
    expect(claudeProjectDir('/h', '/x/y', '/cfg')).toBe('/cfg/projects/-x-y');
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
    const { stat, readdir } = fakeFs({
      '/a': ['f', 'g'],
      '/a/f': 100,
      '/a/g': 50,
    });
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
      return p === '/d'
        ? { size: 0, isDirectory: true }
        : { size: 1, isDirectory: false };
    };
    expect(await pathBytes('/d', stat, async () => names)).toBe(200);
    expect(peak).toBeLessThanOrEqual(16);
  });
});

describe('sessionDiskInfo', () => {
  it('sums jsonl, session folder and file-history', async () => {
    const [jsonl, dir, hist] = claudeSessionPaths(HOME, '/r', ID);
    const { stat, readdir } = fakeFs({
      [jsonl]: 1000,
      [dir]: ['sub'],
      [`${dir}/sub`]: ['t'],
      [`${dir}/sub/t`]: 200,
      [hist]: ['h1'],
      [`${hist}/h1`]: 30,
    });
    expect(await sessionDiskBytes(HOME, '/r', ID, stat, readdir)).toBe(1230);
  });
  it('does not double count when two paths coincide', async () => {
    const { stat, readdir } = fakeFs({ '/p': 5 });
    const { sumUnique } =
      await import('../../../client/harness/index/sessionDisk');
    expect(await sumUnique(['/p', '/p', '/p/'], stat, readdir)).toBe(5);
  });
});

const line = (o: Record<string, unknown>): string => JSON.stringify(o) + '\n';
const T = (iso: string): number => Date.parse(iso);

/** A transcript held in memory, read through the same ranged reader the task uses. */
function transcript(text: string) {
  const readRange = vi.fn(async (_p: string, start: number, length: number) =>
    text.slice(start, start + length),
  );
  return { readRange, size: text.length };
}

describe('recordedDuration', () => {
  it('uses Claude turn duration even with trailing metadata', () => {
    expect(
      recordedDuration(
        line({ type: 'system', subtype: 'turn_duration', durationMs: 61000 }) +
          line({ type: 'cost-state' }),
        'claude',
      ),
    ).toEqual({ turnDurationMs: 61000 });
  });
  it('pairs only the newest Codex turn and never estimates an incomplete one', () => {
    const event = (type: string, timestamp: string) =>
      line({ type: 'event_msg', timestamp, payload: { type } });
    const start = event('task_started', '2026-12-14T18:00:01Z');
    const end = event('task_complete', '2026-12-14T18:01:20Z');
    expect(recordedDuration(start + end, 'codex')).toEqual({
      turnDurationMs: 79000,
    });
    expect(recordedDuration(start + end + start, 'codex')).toEqual({});
    expect(recordedDuration(end, 'codex')).toEqual({});
  });
});
describe('lastMessageAt', () => {
  it('is the last user or assistant message, not the metadata the CLI appends later', async () => {
    const t = transcript(
      line({ type: 'user', timestamp: '2026-12-14T18:00:00.000Z' }) +
        line({ type: 'assistant', timestamp: '2026-12-14T18:01:33.142Z' }) +
        line({ type: 'bridge-session', sessionId: ID }) +
        line({ type: 'api-request-route', sessionId: ID }) +
        line({ type: 'cost-state', sessionId: ID }) +
        line({
          type: 'queue-operation',
          timestamp: '2026-12-20T06:04:21.000Z',
        }),
    );
    expect(await lastMessageAt('/j', t.size, t.readRange)).toBe(
      T('2026-12-14T18:01:33.142Z'),
    );
  });
  it('skips meta user records', async () => {
    const t = transcript(
      line({ type: 'assistant', timestamp: '2026-12-14T10:00:00.000Z' }) +
        line({
          type: 'user',
          isMeta: true,
          timestamp: '2026-12-20T10:00:00.000Z',
        }),
    );
    expect(await lastMessageAt('/j', t.size, t.readRange)).toBe(
      T('2026-12-14T10:00:00.000Z'),
    );
  });
  it('reads further back when the tail is one huge record', async () => {
    const big = 'x'.repeat(300_000);
    const t = transcript(
      line({ type: 'user', timestamp: '2026-12-14T10:00:00.000Z' }) +
        line({ type: 'progress', blob: big }),
    );
    expect(await lastMessageAt('/j', t.size, t.readRange)).toBe(
      T('2026-12-14T10:00:00.000Z'),
    );
  });
  it('is null when no message is found', async () => {
    const t = transcript(line({ type: 'bridge-session' }));
    expect(await lastMessageAt('/j', t.size, t.readRange)).toBeNull();
  });
});

function deps(over: Partial<IndexDeps> = {}): IndexDeps {
  return {
    home: HOME,
    listSessions: async () => [],
    stat: async () => null,
    readdir: async () => [],
    deleteSdkSession: vi.fn(async () => {}),
    rm: vi.fn(async () => {}),
    pruneRefs: vi.fn(async () => {}),
    readRange: async () => '',
    ...over,
  };
}

describe('listSessionRows', () => {
  it('maps sdk info to rows with disk bytes', async () => {
    const [jsonl] = claudeSessionPaths(HOME, '/r', ID);
    const d = deps({
      listSessions: async () => [
        {
          sessionId: ID,
          summary: 'sum',
          customTitle: 'Mine',
          lastModified: 5,
          cwd: '/r',
          gitBranch: 'main',
        },
      ],
      ...fakeFs({ [jsonl]: 42 }),
    });
    const rows = await listSessionRows(d, []);
    expect(rows).toEqual([
      {
        sessionId: ID,
        harness: 'claude',
        title: 'Mine',
        cwd: '/r',
        branch: 'main',
        lastActive: 5,
        diskBytes: 42,
        status: 'not_running',
      },
    ]);
  });
  it('Active is the last message, so an idle transcript the CLI touched does not jump to now', async () => {
    const [jsonl] = claudeSessionPaths(HOME, '/r', ID);
    const t = transcript(
      line({ type: 'assistant', timestamp: '2026-12-14T18:01:33.142Z' }) +
        line({ type: 'cost-state', sessionId: ID }),
    );
    const d = deps({
      listSessions: async () => [
        {
          sessionId: ID,
          summary: 's',
          lastModified: T('2026-12-20T06:04:21.000Z'),
          cwd: '/r',
          fileSize: t.size,
        },
      ],
      ...fakeFs({ [jsonl]: t.size }),
      readRange: t.readRange,
    });
    expect((await listSessionRows(d, []))[0]?.lastActive).toBe(
      T('2026-12-14T18:01:33.142Z'),
    );
    // Polling again with the file unchanged does not read it again.
    await listSessionRows(d, []);
    const reads = t.readRange.mock.calls.length;
    await listSessionRows(d, []);
    expect(t.readRange.mock.calls.length).toBe(reads);
  });
  it('falls back to the file time when the transcript has no message yet', async () => {
    const d = deps({
      listSessions: async () => [
        { sessionId: ID, summary: 's', lastModified: 5, cwd: '/r' },
      ],
    });
    expect((await listSessionRows(d, []))[0]?.lastActive).toBe(5);
  });
  it('is idle only while our own proxy runs it, else not running', async () => {
    const d = deps({
      listSessions: async () => [
        { sessionId: ID, summary: 's', lastModified: 5, cwd: '/r' },
      ],
    });
    expect((await listSessionRows(d, [ID]))[0]).toMatchObject({
      status: 'idle',
    });
    expect((await listSessionRows(d, []))[0]).toMatchObject({
      status: 'not_running',
    });
  });
  it('titles a row from the first real prompt when the summary is a compaction record', async () => {
    const d = deps({
      listSessions: async () => [
        {
          sessionId: ID,
          summary:
            '<artifact-content-authored-by-others/> The summarized conversation included Artifact content.',
          firstPrompt: '<ide_opened_file>a.ts</ide_opened_file> build a game',
          lastModified: 5,
          cwd: '/r',
        },
      ],
    });
    expect((await listSessionRows(d, []))[0]).toMatchObject({
      title: 'build a game',
    });
  });
});

describe('totalsOf', () => {
  const row = (diskBytes: number) => ({
    sessionId: 's',
    harness: 'claude' as const,
    title: '',
    cwd: '',
    lastActive: 0,
    diskBytes,
    status: 'idle' as const,
  });
  it('sums sessions and counts those over 50 MB', () => {
    const mb = 1024 * 1024;
    expect(
      totalsOf([row(10), row(50 * mb), row(50 * mb + 1), row(80 * mb)]),
    ).toEqual({
      claudeBytes: 10 + 50 * mb + 50 * mb + 1 + 80 * mb,
      codexBytes: 0,
      sessionsOver50MB: 2,
    });
  });
  it('counts Codex rows apart and in the over-50 MB figure', () => {
    const mb = 1024 * 1024;
    expect(
      totalsOf([row(10), { ...row(60 * mb), harness: 'codex' as const }]),
    ).toEqual({ claudeBytes: 10, codexBytes: 60 * mb, sessionsOver50MB: 1 });
  });
});

describe('deleteSessionGuarded', () => {
  it('rejects ids that are not uuid-like, touching nothing', async () => {
    const d = deps();
    for (const bad of ['../../etc', '', 'abc', `${ID}/..`, 'x'.repeat(65)]) {
      expect(await deleteSessionGuarded(d, bad, '/r', [])).toEqual({
        ok: false,
      });
    }
    expect(d.rm).not.toHaveBeenCalled();
    expect(d.deleteSdkSession).not.toHaveBeenCalled();
  });
  it('refuses a live session', async () => {
    const d = deps();
    expect(await deleteSessionGuarded(d, ID, '/r', [ID])).toEqual({
      ok: false,
    });
    expect(d.rm).not.toHaveBeenCalled();
  });
  it('deletes a session with no proxy running: the sdk session, the folder and file-history', async () => {
    const d = deps();
    expect(await deleteSessionGuarded(d, ID, '/r', [])).toEqual({ ok: true });
    expect(d.deleteSdkSession).toHaveBeenCalledWith(ID, '/r');
    const [, dir, hist] = claudeSessionPaths(HOME, '/r', ID);
    expect(
      vi
        .mocked(d.rm)
        .mock.calls.map((c) => c[0])
        .sort(),
    ).toEqual([dir, hist].sort());
    expect(d.pruneRefs).toHaveBeenCalledWith('/r', ID);
  });
});
