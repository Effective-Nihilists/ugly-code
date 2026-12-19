// The assets list for a session: tool-call paths plus files new or edited since the
// session's first snapshot (from the harness-index task). A session without snapshots
// gets tool paths only, never every dirty file in the repo. Refreshed when a turn
// ends and when the page becomes visible, never on a timer.
import React from 'react';
import type { ChatItem } from '../../../shared/harness/types';
import { resolveInCwd } from '../../../shared/harness/paths';
import {
  collectAssetsFrom,
  type Asset,
  type ChangedFile,
} from '../assets/sessionAssets';
import { readChangedSince } from '../index/indexClient';

interface Changes {
  root: string;
  entries: ChangedFile[];
}

export function useSessionAssets(
  items: ChatItem[] | undefined,
  cwd: string,
  sessionId: string,
): Asset[] {
  const [changes, setChanges] = React.useState<Changes>({
    root: cwd,
    entries: [],
  });
  const turnEnds = (items ?? []).reduce(
    (n, i) => (i.kind === 'turnEnd' ? n + 1 : n),
    0,
  );

  React.useEffect(() => {
    let alive = true;
    const refresh = (): void => {
      readChangedSince(cwd, sessionId)
        .then((c) => {
          if (alive) setChanges(c ?? { root: cwd, entries: [] });
        })
        .catch((e: unknown) => {
          console.warn('harness: reading changed files failed', e);
        });
    };
    refresh();
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [cwd, sessionId, turnEnds]);

  // Tool paths may be relative to the session cwd; collectAssets wants them absolute.
  const absolute = React.useMemo(
    () =>
      (items ?? []).map((it) =>
        it.kind === 'tool' || it.kind === 'turnEnd'
          ? { ...it, paths: it.paths.map((p) => resolveInCwd(p, cwd)) }
          : it,
      ),
    [items, cwd],
  );
  return React.useMemo(
    () => collectAssetsFrom(absolute, changes.entries, changes.root),
    [absolute, changes],
  );
}
