import { describe, expect, it } from 'vitest';
import {
  buildHomeModel,
  forkDoneRows,
  inboxEntries,
  type LiveStatus,
} from '../../../client/harness/ui/homeModel';
import type { SeenState } from '../../../client/harness/ui/sessionMarks';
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

const FORK = {
  sourceSessionId: 'src',
  rootSessionId: 'src',
  status: 'active' as const,
  createdAt: 2_000,
};
const idle = (id: string, lastTurnEndedAt: number): LiveStatus => ({
  sessionId: id,
  state: 'idle',
  pending: 0,
  lastTurnEndedAt,
});
const seen = (s: Record<string, number> = {}): SeenState => ({
  since: 100,
  seen: s,
});

describe('fork inbox', () => {
  const done = (rows: SessionRow[], live: LiveStatus[], s: SeenState | null) =>
    forkDoneRows(buildHomeModel(rows, live).rows, live, s).map(
      (r) => r.sessionId,
    );

  it('inbox lists a finished unseen fork in accent, not amber', () => {
    const live: LiveStatus[] = [
      idle('f1', 5_000),
      { sessionId: 'q', state: 'needs_you', pending: 1 },
    ];
    const m = buildHomeModel(
      [row('src'), row('f1', { fork: FORK }), row('q')],
      live,
    );
    const entries = inboxEntries(m.inbox, forkDoneRows(m.rows, live, seen()));
    expect(
      entries.map((e) => [e.kind, e.row.sessionId, e.tone, e.label]),
    ).toEqual([
      ['needs_you', 'q', 'warn', 'Answer'],
      ['fork_done', 'f1', 'accent', 'Fork finished'],
    ]);
  });

  it('a seen fork leaves the inbox', () => {
    const rows = [row('f1', { fork: FORK })];
    expect(done(rows, [idle('f1', 5_000)], seen({ f1: 6_000 }))).toEqual([]);
  });

  it('an unseen fork whose idle proxy stopped still shows, until seen', () => {
    const rows = [row('f1', { fork: FORK, lastActive: 5_000 })];
    expect(done(rows, [], seen())).toEqual(['f1']);
    expect(done(rows, [], seen({ f1: 6_000 }))).toEqual([]);
  });

  it('a fork that never ran a turn does not show', () => {
    const rows = [row('f1', { fork: FORK, lastActive: 1_900 })];
    expect(done(rows, [], seen())).toEqual([]);
    expect(
      done(rows, [{ sessionId: 'f1', state: 'idle', pending: 0 }], seen()),
    ).toEqual([]);
  });

  it('only finished active forks: not running, waiting, kept or plain ones', () => {
    const rows = [
      row('busy', { fork: FORK }),
      row('asks', { fork: FORK }),
      row('kept', { fork: { ...FORK, status: 'kept' } }),
      row('plain'),
    ];
    const live: LiveStatus[] = [
      { sessionId: 'busy', state: 'running', pending: 0, lastTurnEndedAt: 3e3 },
      { sessionId: 'asks', state: 'needs_you', pending: 1 },
      idle('kept', 5_000),
      idle('plain', 5_000),
    ];
    expect(done(rows, live, seen())).toEqual([]);
  });

  it('nothing until seen state loads', () => {
    const rows = [row('f1', { fork: FORK })];
    expect(done(rows, [idle('f1', 5_000)], null)).toEqual([]);
  });
});
