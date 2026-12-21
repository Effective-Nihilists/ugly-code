// Favorite sessions for a page: loaded from the harness-index task, toggled
// optimistically (rolled back when the write fails).
import React from 'react';
import {
  listFavoritesFromTask,
  setFavoriteViaTask,
} from '../index/indexClient';

export interface Favorites {
  ids: ReadonlySet<string>;
  toggle: (sessionId: string) => void;
}

// Each session switch mounts a new page: start from the last list known, so the
// panel does not sort once without favorites and then again with them.
let lastKnown: ReadonlySet<string> = new Set();

export function useFavorites(): Favorites {
  const [ids, setIdsState] = React.useState<ReadonlySet<string>>(lastKnown);
  const setIds = React.useCallback((next: ReadonlySet<string>) => {
    lastKnown = next;
    setIdsState(next);
  }, []);
  const idsRef = React.useRef(ids);
  idsRef.current = ids;
  React.useEffect(() => {
    let alive = true;
    listFavoritesFromTask().then(
      (list) => {
        if (alive) setIds(new Set(list));
      },
      (e: unknown) => {
        console.warn('harness: loading favorites failed', e);
      },
    );
    return () => {
      alive = false;
    };
  }, [setIds]);

  const toggle = React.useCallback(
    (sessionId: string) => {
      const before = idsRef.current;
      const favorite = !before.has(sessionId);
      const next = new Set(before);
      if (favorite) next.add(sessionId);
      else next.delete(sessionId);
      setIds(next);
      setFavoriteViaTask(sessionId, favorite).then(
        (list) => {
          setIds(new Set(list));
        },
        (e: unknown) => {
          console.warn('harness: saving a favorite failed', e);
          setIds(before);
        },
      );
    },
    [setIds],
  );

  return { ids, toggle };
}
