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
  it('inbox lists a finished unseen fork in accent, not amber', () => {
    const m = buildHomeModel(
      [row('src'), row('f1', { fork: FORK }), row('q')],
      [idle('f1', 5_000), { sessionId: 'q', state: 'needs_you', pending: 1 }],
      seen(),
    );
    expect(m.forkDone.map((r) => r.sessionId)).toEqual(['f1']);
    const entries = inboxEntries(m.inbox, m.forkDone);
    expect(
      entries.map((e) => [e.kind, e.row.sessionId, e.tone, e.label]),
    ).toEqual([
      ['needs_you', 'q', 'warn', 'Answer'],
      ['fork_done', 'f1', 'accent', 'Fork finished'],
    ]);
  });

  it('a seen fork leaves the inbox', () => {
    const m = buildHomeModel(
      [row('f1', { fork: FORK })],
      [idle('f1', 5_000)],
      seen({ f1: 6_000 }),
    );
    expect(m.forkDone).toEqual([]);
  });

  it('only idle active forks: not running, waiting, kept, plain or stopped ones', () => {
    const rows = [
      row('busy', { fork: FORK }),
      row('asks', { fork: FORK }),
      row('kept', { fork: { ...FORK, status: 'kept' } }),
      row('plain'),
      row('gone', { fork: FORK, lastActive: 9_000 }),
    ];
    const live: LiveStatus[] = [
      { sessionId: 'busy', state: 'running', pending: 0 },
      { sessionId: 'asks', state: 'needs_you', pending: 1 },
      idle('kept', 5_000),
      idle('plain', 5_000),
    ];
    const m = buildHomeModel(rows, live, seen());
    expect(m.forkDone).toEqual([]);
    expect(m.inbox.map((r) => r.sessionId)).toEqual(['asks']);
  });

  it('nothing until seen state loads', () => {
    const m = buildHomeModel([row('f1', { fork: FORK })], [idle('f1', 5_000)]);
    expect(m.forkDone).toEqual([]);
    expect(
      forkDoneRows(m.rows, [idle('f1', 5_000)], null).map((r) => r.sessionId),
    ).toEqual([]);
  });
});
