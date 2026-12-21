import React from 'react';
import { formatElapsed } from './subagentModel';
import { useNow } from './useNow';

export function TaskTime({
  row,
}: {
  row: { sessionId: string; turnStartedAt?: number; turnDurationMs?: number };
}): React.ReactElement | null {
  const start = row.turnStartedAt;
  const now = useNow(start !== undefined);
  const duration =
    start === undefined ? row.turnDurationMs : Math.max(0, now - start);
  if (duration === undefined) return null;
  const value = formatElapsed(duration);
  return (
    <span
      data-id={`task-time-${row.sessionId}`}
      aria-label={`${start === undefined ? 'Last' : 'Current'} task duration ${value}`}
      style={{ fontVariantNumeric: 'tabular-nums' }}
    >
      {' '}
      · {value}
    </span>
  );
}
