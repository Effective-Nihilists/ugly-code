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

export function useFavorites(): Favorites {
  const [ids, setIds] = React.useState<ReadonlySet<string>>(new Set());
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
  }, []);

  const toggle = React.useCallback((sessionId: string) => {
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
  }, []);

  return { ids, toggle };
}
