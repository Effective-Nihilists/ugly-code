import { describe, expect, it } from 'vitest';
import {
  buildHomeModel,
  homeGroups,
} from '../../../client/harness/ui/homeModel';
import type { SessionRow } from '../../../shared/harness/types';

function row(id: string, over: Partial<SessionRow> = {}): SessionRow {
  return {
    sessionId: id,
    harness: 'claude',
    title: id,
    cwd: '/r',
    lastActive: 1000,
    diskBytes: 10,
    status: 'not_running',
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
    const m = buildHomeModel(
      [row('a')],
      [{ sessionId: 'a', state: 'running', pending: 0 }],
    );
    expect(m.rows[0].status).toBe('working');
    expect(m.inbox).toEqual([]);
  });

  it('a session with no proxy of ours is not running, whatever the row said', () => {
    const m = buildHomeModel([row('a', { status: 'idle', lastActive: 1 })], []);
    expect(m.rows[0].status).toBe('not_running');
    expect(m.inbox).toEqual([]);
  });

  it('a resting proxy of ours is idle', () => {
    const m = buildHomeModel(
      [row('a')],
      [{ sessionId: 'a', state: 'idle', pending: 0 }],
    );
    expect(m.rows[0].status).toBe('idle');
  });

  it('totals and over50MB', () => {
    const MB = 1024 * 1024;
    const m = buildHomeModel(
      [
        row('a', { diskBytes: 60 * MB, lastActive: 1 }),
        row('b', { diskBytes: 40 * MB, lastActive: 3 }),
        row('c', { diskBytes: 51 * MB, lastActive: 2 }),
      ],
      [],
    );
    expect(m.totalBytes).toBe(151 * MB);
    expect(m.over50MB).toBe(2);
    expect(m.rows.map((r) => r.sessionId)).toEqual(['b', 'c', 'a']);
  });

  it('inbox is most recent first', () => {
    const m = buildHomeModel(
      [row('a', { lastActive: 1 }), row('b', { lastActive: 7 })],
      [
        { sessionId: 'a', state: 'needs_you', pending: 1 },
        { sessionId: 'b', state: 'needs_you', pending: 1 },
      ],
    );
    expect(m.inbox.map((r) => r.sessionId)).toEqual(['b', 'a']);
  });
});

describe('homeGroups', () => {
  const rows = [
    row('a', { title: 'Alpha', diskBytes: 5, status: 'idle' }),
    row('b', { title: 'Beta', diskBytes: 50 }),
    row('c', { title: 'Gamma', diskBytes: 20 }),
  ];
  const favorites = new Set(['c']);

  it('puts favorites in their own group above the rest', () => {
    const g = homeGroups(rows, { query: '', filter: 'all', favorites });
    expect(g.favorites.map((r) => r.sessionId)).toEqual(['c']);
    expect(g.rest.map((r) => r.sessionId)).toEqual(['a', 'b']);
  });

  it('the Favorites filter keeps only favorites, and search still applies', () => {
    expect(
      homeGroups(rows, { query: '', filter: 'favorites', favorites }),
    ).toEqual({ favorites: [rows[2]], rest: [] });
    expect(
      homeGroups(rows, { query: 'alp', filter: 'favorites', favorites }),
    ).toEqual({ favorites: [], rest: [] });
    expect(
      homeGroups(rows, { query: 'gam', filter: 'all', favorites }).favorites,
    ).toHaveLength(1);
  });

  it('running and largest apply inside each group', () => {
    expect(
      homeGroups(rows, { query: '', filter: 'running', favorites }).rest.map(
        (r) => r.sessionId,
      ),
    ).toEqual(['a']);
    const big = homeGroups(rows, {
      query: '',
      filter: 'largest',
      favorites: new Set(['a', 'b']),
    });
    expect(big.favorites.map((r) => r.sessionId)).toEqual(['b', 'a']);
  });
});
