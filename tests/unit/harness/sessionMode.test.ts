import { describe, expect, it, vi } from 'vitest';
import { resolveSessionMode, shouldResume } from '../../../client/harness/ui/sessionMode';
import type { SessionRow } from '../../../shared/harness/types';

const row = (status: SessionRow['status']): SessionRow => ({ sessionId: 's1', harness: 'claude', title: 't', cwd: '/r', lastActive: 1, diskBytes: 4096, status });

describe('resolveSessionMode', () => {
  it('attaches when our own proxy is live, and still reports disk size', async () => {
    const listRows = vi.fn(async () => [row('idle')]);
    expect(await resolveSessionMode('s1', { liveSessionIds: async () => ['s1'], listRows })).toEqual({ mode: 'live', exists: true, diskBytes: 4096 });
  });
  it('stays live when the index fails but our proxy is live', async () => {
    const listRows = vi.fn(async () => { throw new Error('index down'); });
    expect(await resolveSessionMode('s1', { liveSessionIds: async () => ['s1'], listRows })).toEqual({ mode: 'live', exists: false });
  });
  it('watches a watch_only row', async () => {
    expect((await resolveSessionMode('s1', { liveSessionIds: async () => [], listRows: async () => [row('watch_only')] })).mode).toBe('watch');
  });
  it('opens a proxy for idle or unknown sessions (no disk until known)', async () => {
    expect((await resolveSessionMode('s1', { liveSessionIds: async () => [], listRows: async () => [row('idle')] })).mode).toBe('live');
    expect(await resolveSessionMode('s1', { liveSessionIds: async () => [], listRows: async () => [] })).toEqual({ mode: 'live', exists: false });
  });
  it('a maybe-terminal row watches but may be taken over', async () => {
    const r = await resolveSessionMode('s1', { liveSessionIds: async () => [], listRows: async () => [{ ...row('watch_only'), maybeTerminal: true }] });
    expect(r).toMatchObject({ mode: 'watch', canTakeOver: true });
    expect((await resolveSessionMode('s1', { liveSessionIds: async () => [], listRows: async () => [row('watch_only')] })).canTakeOver).toBeUndefined();
  });
  it('a ?new=1 link resumes once the session exists (reopen after restart)', () => {
    expect(shouldResume(true, { mode: 'live', exists: true })).toBe(true);
    expect(shouldResume(true, { mode: 'live', exists: false })).toBe(false);
    expect(shouldResume(false, { mode: 'live', exists: false })).toBe(true);
  });
});
