// Pure rules for the session list marks: Needs you, Working, New (finished a
// turn since you last looked) or nothing; and the session panel's order.
import type { SessionRow } from '../../../shared/harness/types';
import type { LiveStatus } from './homeModel';

export interface SeenState {
  /** When seen-tracking began: anything that finished earlier counts as seen. */
  since: number;
  seen: Readonly<Record<string, number>>;
}

export type RowMark = 'needs_you' | 'working' | 'new' | null;

/** When the session last finished a turn: its live proxy's last turn end, else the transcript's mtime. */
export function lastFinishedAt(
  row: SessionRow,
  live: LiveStatus | undefined,
): number {
  return live?.lastTurnEndedAt ?? row.lastActive;
}

/** Finished since you last looked, and not working or waiting on you now. False until seen state loads. */
export function isNew(
  row: SessionRow,
  live: LiveStatus | undefined,
  seen: SeenState | null,
): boolean {
  if (seen === null) return false;
  if (row.status === 'working' || row.status === 'needs_you') return false;
  const lastSeen = Math.max(seen.since, seen.seen[row.sessionId] ?? -Infinity);
  return lastFinishedAt(row, live) > lastSeen;
}

export function newSessionIds(
  rows: SessionRow[],
  live: LiveStatus[],
  seen: SeenState | null,
): Set<string> {
  const byId = new Map(live.map((l) => [l.sessionId, l]));
  return new Set(
    rows
      .filter((r) => isNew(r, byId.get(r.sessionId), seen))
      .map((r) => r.sessionId),
  );
}

export function rowMark(
  status: SessionRow['status'],
  unseen: boolean,
): RowMark {
  if (status === 'needs_you') return 'needs_you';
  if (status === 'working') return 'working';
  return unseen ? 'new' : null;
}

/** New sessions lead each group. Preserve manual ordering across activity updates. */
export function panelOrder(
  rows: SessionRow[],
  favorites: ReadonlySet<string>,
  query: string,
  layout?: import('./panelLayout').PanelLayout,
): SessionRow[] {
  const ranks = new Map(layout?.ids.map((id, i) => [id, i]));
  const rank = (r: SessionRow): number =>
    ranks.get(r.sessionId) ??
    (r.createdAt !== undefined && r.createdAt > (layout?.savedAt ?? 0)
      ? -1
      : ranks.size);

  const q = query.trim().toLowerCase();
  const hit = rows
    .filter(
      (r) =>
        q === '' ||
        r.title.toLowerCase().includes(q) ||
        r.cwd.toLowerCase().includes(q),
    )
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        (b.createdAt ?? b.lastActive) - (a.createdAt ?? a.lastActive),
    );
  return [
    ...hit.filter((r) => favorites.has(r.sessionId)),
    ...hit.filter((r) => !favorites.has(r.sessionId)),
  ];
}

/** Keep the user's place even if stopping the task changes the list before deletion.
 * Skip sessions that also disappeared and use the new row's up-to-date folder. */
export function nextSessionAfterDelete(
  deleted: string,
  before: readonly SessionRow[],
  remaining: readonly SessionRow[],
): SessionRow | undefined {
  const available = new Map(remaining.map((row) => [row.sessionId, row]));
  // The index may still include a deleted transcript for one poll.
  available.delete(deleted);
  const at = before.findIndex((row) => row.sessionId === deleted);
  for (let i = at + 1; i < before.length; i++) {
    const next = available.get(before[i].sessionId);
    if (next) return next;
  }
  for (let i = at - 1; i >= 0; i--) {
    const previous = available.get(before[i].sessionId);
    if (previous) return previous;
  }
  return remaining.find((row) => row.sessionId !== deleted);
}
