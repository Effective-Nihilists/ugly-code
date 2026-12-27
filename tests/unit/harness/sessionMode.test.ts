import { describe, expect, it, vi } from 'vitest';
import {
  resolveSession,
  shouldResume,
} from '../../../client/harness/ui/sessionMode';
import type { SessionRow } from '../../../shared/harness/types';

const row = (status: SessionRow['status']): SessionRow => ({
  sessionId: 's1',
  harness: 'claude',
  title: 't',
  cwd: '/r',
  lastActive: 1,
  diskBytes: 4096,
  status,
});

describe('resolveSession', () => {
  it('maps an old Guardian review URL to the parent without treating the helper as a chat', async () => {
    const parent = {
      ...row('idle'),
      harness: 'codex' as const,
      guardianIds: ['review'],
    };
    const deps = {
      liveSessionIds: async () => [],
      listRows: async () => [parent],
      resumeOnly: true,
    };
    expect(await resolveSession('review', deps)).toEqual({
      exists: true,
      guardianOwner: { sessionId: 's1', cwd: '/r' },
    });
    expect(await resolveSession('s1', deps)).toEqual({
      exists: true,
      diskBytes: 4096,
    });
  });
  it('attaches when our own proxy is live, and still reports disk size', async () => {
    const listRows = vi.fn(async () => [row('idle')]);
    expect(
      await resolveSession('s1', {
        liveSessionIds: async () => ['s1'],
        listRows,
      }),
    ).toEqual({ exists: true, diskBytes: 4096 });
    expect(listRows).toHaveBeenCalledWith(['s1']);
  });
  it('a fork opens in the folder the index names, not the one in a stale link', async () => {
    const fork = {
      sourceSessionId: 'a',
      rootSessionId: 'a',
      status: 'kept' as const,
    };
    expect(
      await resolveSession('s1', {
        liveSessionIds: async () => [],
        listRows: async () => [{ ...row('not_running'), fork }],
      }),
    ).toEqual({ exists: true, diskBytes: 4096, cwd: '/r' });
  });
  it('still opens when the index fails but our proxy is live', async () => {
    const listRows = vi.fn(async () => {
      throw new Error('index down');
    });
    expect(
      await resolveSession('s1', {
        liveSessionIds: async () => ['s1'],
        listRows,
      }),
    ).toEqual({ exists: true });
  });
  it('fails when the index fails and nothing of ours runs it', async () => {
    const listRows = vi.fn(async () => {
      throw new Error('index down');
    });
    await expect(
      resolveSession('s1', { liveSessionIds: async () => [], listRows }),
    ).rejects.toThrow('index down');
  });
  it('a session with a transcript and no proxy (e.g. started in a terminal) exists, so it is resumed', async () => {
    const r = await resolveSession('s1', {
      liveSessionIds: async () => [],
      listRows: async () => [row('not_running')],
    });
    expect(r).toEqual({ exists: true, diskBytes: 4096 });
    expect(shouldResume(false, r)).toBe(true);
    expect(shouldResume(true, r)).toBe(true);
  });
  it('an unknown session does not exist (no disk until known)', async () => {
    expect(
      await resolveSession('s1', {
        liveSessionIds: async () => [],
        listRows: async () => [],
      }),
    ).toEqual({ exists: false });
  });
  it('a ?new=1 link resumes once the session exists (reopen after restart)', () => {
    expect(shouldResume(true, { exists: true })).toBe(true);
    expect(shouldResume(true, { exists: false })).toBe(false);
    expect(shouldResume(false, { exists: false })).toBe(true);
  });
});

it('resumes the live writer when the index hangs during reload', async () => {
  vi.useFakeTimers();
  try {
    const pending = resolveSession('s1', {
      liveSessionIds: async () => ['s1'],
      listRows: () => new Promise(() => {}),
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(shouldResume(true, await pending)).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('uses the last known fork folder for an existing link if the index stalls', async () => {
  vi.useFakeTimers();
  try {
    const pending = resolveSession('s1', {
      resumeOnly: true,
      cachedRow: {
        ...row('not_running'),
        fork: { sourceSessionId: 'a', rootSessionId: 'a', status: 'kept' },
      },
      liveSessionIds: async () => [],
      listRows: () => new Promise(() => {}),
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toEqual({ exists: true, cwd: '/r', diskBytes: 4096 });
  } finally {
    vi.useRealTimers();
  }
});

it('resumes an existing deep link without cached rows when the index fails', async () => {
  const result = await resolveSession('s1', {
    resumeOnly: true,
    liveSessionIds: async () => [],
    listRows: async () => {
      throw new Error('index down');
    },
  });
  expect(shouldResume(false, result)).toBe(true);
});
