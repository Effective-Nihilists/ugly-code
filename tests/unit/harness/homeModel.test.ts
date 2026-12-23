import { describe, expect, it } from 'vitest';
import {
  buildHomeModel,
  harnessKinds,
  homeGroups,
  forkOfText,
  rowSubtitle,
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

  it('a resting proxy with a running sub-agent is working', () => {
    const m = buildHomeModel(
      [row('a')],
      [{ sessionId: 'a', state: 'idle', pending: 0, agents: 2 }],
    );
    expect(m.rows[0].status).toBe('working');
  });

  it('a question still wins over running sub-agents', () => {
    const m = buildHomeModel(
      [row('a')],
      [{ sessionId: 'a', state: 'idle', pending: 1, agents: 1 }],
    );
    expect(m.rows[0].status).toBe('needs_you');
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

  it('running and largest ignore favorite grouping', () => {
    expect(
      homeGroups([rows[0], rows[1], { ...rows[2], status: 'working' }], {
        query: '',
        filter: 'running',
        favorites,
      }).rest.map((r) => r.sessionId),
    ).toEqual(['a', 'c']);
    const big = homeGroups(rows, {
      query: '',
      filter: 'largest',
      favorites: new Set(['a', 'b']),
    });
    expect(big.favorites).toEqual([]);
    expect(big.rest.map((r) => r.sessionId)).toEqual(['b', 'c', 'a']);
  });
});

describe('harness filter', () => {
  const rows = [
    row('a', { lastActive: 3 }),
    row('b', { harness: 'codex', lastActive: 2 }),
    row('c', { harness: 'codex', lastActive: 1 }),
  ];
  const favorites = new Set(['c']);

  it('keeps one harness, alongside the other filters', () => {
    const ids = (h: 'all' | 'claude' | 'codex') => {
      const g = homeGroups(rows, {
        query: '',
        filter: 'all',
        favorites,
        harness: h,
      });
      return [...g.favorites, ...g.rest].map((r) => r.sessionId);
    };
    expect(ids('all')).toEqual(['c', 'a', 'b']);
    expect(ids('claude')).toEqual(['a']);
    expect(ids('codex')).toEqual(['c', 'b']);
    expect(
      homeGroups(rows, {
        query: '',
        filter: 'favorites',
        favorites,
        harness: 'claude',
      }).favorites,
    ).toEqual([]);
  });

  it('harnessKinds says which kinds are present', () => {
    expect(harnessKinds(rows)).toEqual({ claude: true, codex: true });
    expect(harnessKinds([row('a')])).toEqual({ claude: true, codex: false });
    expect(harnessKinds([])).toEqual({ claude: false, codex: false });
  });
});

describe('row subtitle', () => {
  it('names the session agent before the branch', () => {
    const c = row('c', { cwd: '/w/app', branch: 'main' });
    const x = row('x', { cwd: '/w/app', harness: 'codex', branch: 'dev' });
    expect(rowSubtitle(c)).toBe('app · Claude · main');
    expect(rowSubtitle(x)).toBe('app · Codex · dev');
    expect(rowSubtitle({ ...x, branch: undefined })).toBe('app · Codex');
  });

  it('a fork names its repo, not its worktree, and the session it came from', () => {
    const fork = {
      sourceSessionId: 's',
      rootSessionId: 's',
      status: 'active' as const,
      sourceTitle: 'Login page',
      repoRoot: '/w/app',
    };
    const f = row('f', { cwd: '/h/.ugly-code/forks/7715ca53', fork });
    expect(rowSubtitle(f)).toBe('app · Claude');
    expect(forkOfText(fork)).toBe('Fork of Login page');
    expect(forkOfText({ status: 'kept' })).toBe('Fork');
    expect(forkOfText({ ...fork, status: 'discarded' })).toBe(
      'Discarded fork of Login page',
    );
  });
});

it('lists an empty live Codex thread once before its first message and hands the row to the index', () => {
  const live = [
    {
      sessionId: 'thread',
      harness: 'codex',
      state: 'idle',
      pending: 0,
      draft: { cwd: '/work', createdAt: 23 },
    },
  ] as const;
  expect(buildHomeModel([], [...live]).rows).toMatchObject([
    {
      title: 'New session',
      sessionId: 'thread',
      cwd: '/work',
      harness: 'codex',
    },
  ]);
  expect(
    buildHomeModel(
      [row('thread', { title: 'Saved title', harness: 'codex' })],
      [...live],
    ).rows.map((r) => r.title),
  ).toEqual(['Saved title']);
  expect(buildHomeModel([], []).rows).toEqual([]);
});
