import { describe, expect, it, vi } from 'vitest';
import { resolveSessionMode } from '../../../client/harness/ui/sessionMode';
import type { SessionRow } from '../../../shared/harness/types';

const row = (status: SessionRow['status']): SessionRow => ({ sessionId: 's1', harness: 'claude', title: 't', cwd: '/r', lastActive: 1, diskBytes: 1, status });

describe('resolveSessionMode', () => {
  it('attaches when our own proxy is live, without asking the index', async () => {
    const listRows = vi.fn();
    expect(await resolveSessionMode('s1', { liveSessionIds: async () => ['s1'], listRows })).toBe('live');
    expect(listRows).not.toHaveBeenCalled();
  });
  it('watches a watch_only row', async () => {
    expect(await resolveSessionMode('s1', { liveSessionIds: async () => [], listRows: async () => [row('watch_only')] })).toBe('watch');
  });
  it('opens a proxy for idle or unknown sessions', async () => {
    expect(await resolveSessionMode('s1', { liveSessionIds: async () => [], listRows: async () => [row('idle')] })).toBe('live');
    expect(await resolveSessionMode('s1', { liveSessionIds: async () => [], listRows: async () => [] })).toBe('live');
  });
});
