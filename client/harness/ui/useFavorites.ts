// Favorite sessions for a page: read from this computer's harness-index task (the
// one copy, which its phones read and write too), so they are polled: a star set
// on the phone shows here. Toggles are optimistic, rolled back when the write fails.
import React from 'react';
import {
  listFavoritesFromTask,
  setFavoriteViaTask,
} from '../index/indexClient';

export const FAVORITES_POLL_MS = 5000;

export interface Favorites {
  ids: ReadonlySet<string>;
  toggle: (sessionId: string) => void;
}

// Each session switch mounts a new page: start from the last list known, so the
// panel does not sort once without favorites and then again with them.
let lastKnown: ReadonlySet<string> = new Set();

function same(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((x) => b.has(x));
}

export function useFavorites(): Favorites {
  const [ids, setIdsState] = React.useState<ReadonlySet<string>>(lastKnown);
  const idsRef = React.useRef(ids);
  const setIds = React.useCallback((next: ReadonlySet<string>) => {
    if (same(next, idsRef.current)) return;
    idsRef.current = next;
    lastKnown = next;
    setIdsState(next);
  }, []);
  // Bumped as a toggle starts and ends: a list read before then is out of date.
  const edits = React.useRef(0);
  React.useEffect(() => {
    let alive = true;
    const load = (): void => {
      const at = edits.current;
      listFavoritesFromTask().then(
        (list) => {
          if (alive && at === edits.current) setIds(new Set(list));
        },
        (e: unknown) => {
          console.warn('harness: loading favorites failed', e);
        },
      );
    };
    load();
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, FAVORITES_POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [setIds]);

  const toggle = React.useCallback(
    (sessionId: string) => {
      const before = idsRef.current;
      const favorite = !before.has(sessionId);
      const next = new Set(before);
      if (favorite) next.add(sessionId);
      else next.delete(sessionId);
      const mine = ++edits.current;
      setIds(next);
      setFavoriteViaTask(sessionId, favorite)
        .then(
          (list) => {
            if (mine === edits.current) setIds(new Set(list));
          },
          (e: unknown) => {
            console.warn('harness: saving a favorite failed', e);
            if (mine === edits.current) setIds(before);
          },
        )
        .finally(() => {
          edits.current++;
        });
    },
    [setIds],
  );

  return { ids, toggle };
}
