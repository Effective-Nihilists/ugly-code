import { describe, expect, it } from 'vitest';
import type { SessionRow } from '../../../shared/harness/types';
import {
  isNew,
  lastFinishedAt,
  newSessionIds,
  nextSessionAfterDelete,
  panelOrder,
  rowMark,
} from '../../../client/harness/ui/sessionMarks';

const row = (sessionId: string, o: Partial<SessionRow> = {}): SessionRow => ({
  sessionId,
  harness: 'claude',
  title: sessionId,
  cwd: `/w/${sessionId}`,
  lastActive: 1000,
  diskBytes: 1,
  status: 'not_running',
  ...o,
});

describe('lastFinishedAt', () => {
  it('uses the live proxy turn end, else the transcript time', () => {
    expect(lastFinishedAt(row('a', { lastActive: 500 }), undefined)).toBe(500);
    expect(
      lastFinishedAt(row('a', { lastActive: 500 }), {
        sessionId: 'a',
        state: 'idle',
        pending: 0,
      }),
    ).toBe(500);
    expect(
      lastFinishedAt(row('a', { lastActive: 500 }), {
        sessionId: 'a',
        state: 'idle',
        pending: 0,
        lastTurnEndedAt: 900,
      }),
    ).toBe(900);
  });
});

describe('isNew', () => {
  const seen = { since: 100, seen: { a: 2000 } };
  it('is new when it finished after you last looked', () => {
    expect(
      isNew(row('a', { lastActive: 2500, status: 'idle' }), undefined, seen),
    ).toBe(true);
    expect(isNew(row('a', { lastActive: 1500 }), undefined, seen)).toBe(false);
    expect(isNew(row('a', { lastActive: 2000 }), undefined, seen)).toBe(false);
  });
  it('a session never looked at counts as seen at `since`', () => {
    expect(isNew(row('b', { lastActive: 50 }), undefined, seen)).toBe(false);
    expect(isNew(row('b', { lastActive: 150 }), undefined, seen)).toBe(true);
  });
  it('never while working or waiting on you, nor before seen state loads', () => {
    expect(
      isNew(row('b', { lastActive: 9000, status: 'working' }), undefined, seen),
    ).toBe(false);
    expect(
      isNew(
        row('b', { lastActive: 9000, status: 'needs_you' }),
        undefined,
        seen,
      ),
    ).toBe(false);
    expect(isNew(row('b', { lastActive: 9000 }), undefined, null)).toBe(false);
  });
  it('a live proxy counts from its last turn end', () => {
    const live = {
      sessionId: 'a',
      state: 'idle' as const,
      pending: 0,
      lastTurnEndedAt: 3000,
    };
    expect(
      isNew(row('a', { lastActive: 1000, status: 'idle' }), live, seen),
    ).toBe(true);
    expect(
      isNew(row('a', { lastActive: 1000, status: 'idle' }), live, {
        since: 100,
        seen: { a: 3000 },
      }),
    ).toBe(false);
  });
  it('newSessionIds collects them across rows', () => {
    const rows = [
      row('a', { lastActive: 2500 }),
      row('b', { lastActive: 50 }),
      row('c', { lastActive: 300 }),
    ];
    expect([...newSessionIds(rows, [], seen)].sort()).toEqual(['a', 'c']);
  });
});

describe('rowMark', () => {
  it('shows one mark: needs you, then working, then new, else none', () => {
    expect(rowMark('needs_you', true)).toBe('needs_you');
    expect(rowMark('working', true)).toBe('working');
    expect(rowMark('idle', true)).toBe('new');
    expect(rowMark('not_running', true)).toBe('new');
    expect(rowMark('idle', false)).toBeNull();
    expect(rowMark('not_running', false)).toBeNull();
  });
});

describe('panelOrder', () => {
  const rows = [
    row('old', { lastActive: 100, title: 'Old work' }),
    row('fav-old', { lastActive: 50, title: 'Pinned thing' }),
    row('recent', {
      lastActive: 900,
      title: 'Recent work',
      cwd: '/w/ugly-code',
    }),
    row('fav-new', { lastActive: 800, title: 'Pinned new' }),
  ];
  it('uses creation time before recent activity', () => {
    expect(
      panelOrder(
        [
          row('old', { createdAt: 1, lastActive: 9 }),
          row('new', { createdAt: 2, lastActive: 3 }),
        ],
        new Set(),
        '',
      ).map((r) => r.sessionId),
    ).toEqual(['new', 'old']);
  });
  it('favorites first, then by most recent activity', () => {
    expect(
      panelOrder(rows, new Set(['fav-old', 'fav-new']), '').map(
        (r) => r.sessionId,
      ),
    ).toEqual(['fav-new', 'fav-old', 'recent', 'old']);
  });
  it('filters by title or folder', () => {
    expect(
      panelOrder(rows, new Set(), 'pinned').map((r) => r.sessionId),
    ).toEqual(['fav-new', 'fav-old']);
    expect(
      panelOrder(rows, new Set(), 'ugly-code').map((r) => r.sessionId),
    ).toEqual(['recent']);
  });
});

describe('nextSessionAfterDelete', () => {
  const before = [row('z'), row('b'), row('a'), row('c')];
  it('follows the displayed order and uses the current session metadata', () => {
    const moved = row('a', { harness: 'codex', cwd: '/new' });
    expect(
      nextSessionAfterDelete('b', before, [row('c'), row('z'), moved]),
    ).toBe(moved);
  });
  it('skips removed neighbors and falls back to the previous visible row at the end', () => {
    expect(nextSessionAfterDelete('b', before, [row('z'), row('c')])).toEqual(
      row('c'),
    );
    expect(nextSessionAfterDelete('c', before, [row('z'), row('b')])).toEqual(
      row('b'),
    );
  });
  it('picks a newly arrived session if no displayed neighbor remains', () => {
    expect(nextSessionAfterDelete('b', before, [row('b'), row('new')])).toEqual(
      row('new'),
    );
  });
  it('returns home only if nothing else remains, even on a stale index', () => {
    expect(nextSessionAfterDelete('b', before, [row('b')])).toBeUndefined();
    expect(nextSessionAfterDelete('b', before, [])).toBeUndefined();
  });
});
