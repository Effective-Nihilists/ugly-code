import { describe, expect, it } from 'vitest';
import { buildHomeModel } from '../../../client/harness/ui/homeModel';
import type { SessionRow } from '../../../shared/harness/types';

function row(id: string, over: Partial<SessionRow> = {}): SessionRow {
  return {
    sessionId: id,
    harness: 'claude',
    title: id,
    cwd: '/r',
    lastActive: 1000,
    diskBytes: 10,
    status: 'idle',
    ...over,
  };
}

describe('buildHomeModel', () => {
  it('live pending makes needs_you and puts it in the inbox', () => {
    const m = buildHomeModel(
      [row('a', { lastActive: 5 }), row('b', { lastActive: 9 })],
      [{ sessionId: 'a', state: 'needs_you', pending: 2 }],
    );
    expect(m.rows.find((r) => r.sessionId === 'a')?.status).toBe('needs_you');
    expect(m.inbox.map((r) => r.sessionId)).toEqual(['a']);
  });

  it('running proxy makes working', () => {
    const m = buildHomeModel([row('a')], [{ sessionId: 'a', state: 'running', pending: 0 }]);
    expect(m.rows[0].status).toBe('working');
    expect(m.inbox).toEqual([]);
  });

  it('watch_only stays watch_only even when stale', () => {
    const m = buildHomeModel([row('a', { status: 'watch_only', lastActive: 1 })], []);
    expect(m.rows[0].status).toBe('watch_only');
    expect(m.inbox).toEqual([]);
  });

  it('totals and over50MB', () => {
    const MB = 1024 * 1024;
    const m = buildHomeModel(
      [row('a', { diskBytes: 60 * MB, lastActive: 1 }), row('b', { diskBytes: 40 * MB, lastActive: 3 }), row('c', { diskBytes: 51 * MB, lastActive: 2 })],
      [],
    );
    expect(m.totalBytes).toBe(151 * MB);
    expect(m.over50MB).toBe(2);
    expect(m.rows.map((r) => r.sessionId)).toEqual(['b', 'c', 'a']);
  });

  it('inbox is most recent first', () => {
    const m = buildHomeModel(
      [row('a', { status: 'needs_you', lastActive: 1 }), row('b', { status: 'needs_you', lastActive: 7 })],
      [],
    );
    expect(m.inbox.map((r) => r.sessionId)).toEqual(['b', 'a']);
  });
});
