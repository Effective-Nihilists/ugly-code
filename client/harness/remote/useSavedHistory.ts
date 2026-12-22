import React from 'react';
import {
  HistoryPageSchema,
  type HistoryPage,
} from '../../../shared/harness/remote';
import { pageRelay } from './remoteClient';

// A stopped session has no event lease. Keep this snapshot mounted through
// startup so neither the draft nor the scroll position is lost during attach.
export function useSavedHistory(
  computerId: string,
  sessionId: string,
  enabled: boolean,
) {
  const [page, setPage] = React.useState<HistoryPage>();
  const [error, setError] = React.useState<string>();
  const [busy, setBusy] = React.useState(false);
  const read = React.useCallback(
    async (before?: number) => {
      setBusy(true);
      setError(undefined);
      try {
        const older = await pageRelay().call(
          computerId,
          'sessionHistory',
          { sessionId, payload: { before }, timeoutMs: 30000 },
          HistoryPageSchema,
        );
        if (before !== undefined && older.before >= before)
          throw new Error('History changed. Reopen this session.');
        setPage((current) =>
          current && before !== undefined
            ? {
                before: older.before,
                snap: {
                  ...current.snap,
                  items: [...older.snap.items, ...current.snap.items],
                },
              }
            : older,
        );
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [computerId, sessionId],
  );
  React.useEffect(() => {
    if (enabled) void read();
  }, [enabled, read]);
  return {
    page,
    busy,
    error,
    more: () => {
      if (!busy) void read(page?.before);
    },
  };
}
