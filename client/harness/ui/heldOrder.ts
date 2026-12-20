// A session list that holds still while you point at it. The list polls every
// few seconds and sorts by last activity, so a row can move just as you click
// it. While held (pointer over the list, or focus inside it) rows keep the
// order they were shown in: new rows go to the end, gone rows drop out. On
// release the list takes its sorted order again.
import React from 'react';

/** `rows` in the order of `shown` (ids); rows not shown before go last. */
export function holdOrder<T extends { sessionId: string }>(
  shown: readonly string[] | null,
  rows: readonly T[],
): T[] {
  if (shown === null) return [...rows];
  const at = new Map(shown.map((id, i) => [id, i]));
  const kept = rows
    .filter((r) => at.has(r.sessionId))
    .sort((a, b) => (at.get(a.sessionId) ?? 0) - (at.get(b.sessionId) ?? 0));
  const added = rows.filter((r) => !at.has(r.sessionId));
  return [...kept, ...added];
}

export interface Hold {
  held: boolean;
  /** Spread on the list's container. */
  holdProps: {
    onPointerEnter: () => void;
    onPointerLeave: () => void;
    onFocus: () => void;
    onBlur: (e: React.FocusEvent) => void;
  };
}

/** Held while the pointer is over the container or focus is inside it. */
export function useHold(): Hold {
  const [pointer, setPointer] = React.useState(false);
  const [focus, setFocus] = React.useState(false);
  const holdProps = React.useMemo(
    () => ({
      onPointerEnter: () => {
        setPointer(true);
      },
      onPointerLeave: () => {
        setPointer(false);
      },
      onFocus: () => {
        setFocus(true);
      },
      onBlur: (e: React.FocusEvent) => {
        const to = e.relatedTarget as Node | null;
        if (!to || !e.currentTarget.contains(to)) setFocus(false);
      },
    }),
    [],
  );
  return { held: pointer || focus, holdProps };
}

/**
 * `rows` as shown: while `held`, in the order they were last shown. A change of
 * `resetKey` (search text, filter) drops that memory: the user asked for a new list.
 */
export function useHeldOrder<T extends { sessionId: string }>(
  rows: readonly T[],
  held: boolean,
  resetKey: string,
): T[] {
  const [shown, setShown] = React.useState<{
    key: string;
    ids: string[];
  } | null>(null);
  const prev = shown?.key === resetKey ? shown.ids : null;
  const out = held ? holdOrder(prev, rows) : [...rows];
  const ids = out.map((r) => r.sessionId);
  const same =
    shown?.key === resetKey &&
    shown.ids.length === ids.length &&
    shown.ids.every((id, i) => id === ids[i]);
  // Remember what was shown, so a hold that starts now freezes this order.
  React.useEffect(() => {
    if (!same) setShown({ key: resetKey, ids });
  });
  return out;
}
