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
