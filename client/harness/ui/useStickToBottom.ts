// Keep a chat list pinned to its bottom while the reader is there, and let go
// when they scroll up. Following used to run only on DOM mutations inside the
// list, with "at the bottom" measured against the window's height instead of
// the list's. So anything that changed the list's size without a mutation in
// it (the view getting shorter as the composer grows or the window resizes, an
// image or font loading, a scroll event racing new content) left the view
// above the latest message. Here a ResizeObserver on the list and every row,
// plus a MutationObserver, follow every size change, and a scroll away from
// the bottom only lets go when the reader made it.
import React from 'react';

/** Within this many px of the bottom counts as at the bottom. */
export const STICK_PX = 80;
/** A wheel, touch or key within this long before a scroll means the reader scrolled. */
const USER_MS = 400;

export interface ScrollFacts {
  stuck: boolean;
  /** px from the bottom now. */
  gap: number;
  height: number;
  client: number;
  /** scrollHeight and clientHeight when we last pinned to the bottom. */
  pinned: { height: number; client: number };
  /** The reader used the wheel, touch or a key just now. */
  userRecent: boolean;
}

/** Whether the list stays pinned after a scroll event. */
export function stuckAfterScroll(f: ScrollFacts): boolean {
  if (f.gap <= STICK_PX) return true;
  if (!f.stuck || f.userRecent) return false;
  // Pinned, and away from the bottom with no input: if the content or the
  // view changed since we pinned, the gap is that change; stay pinned.
  const changed = f.height !== f.pinned.height || f.client !== f.pinned.client;
  return changed;
}

export interface StickToBottom {
  /** The reader scrolled up: show "Jump to latest". */
  away: boolean;
  /** Scroll to the bottom and follow again (send, jump). */
  pin: () => void;
}

/** `boxRef` wraps the scrolling list (its first `[role="list"]` child). */
export function useStickToBottom(
  boxRef: React.RefObject<HTMLElement | null>,
): StickToBottom {
  const [away, setAway] = React.useState(false);
  const pinRef = React.useRef<() => void>(() => undefined);

  React.useEffect(() => {
    const el = boxRef.current?.querySelector<HTMLElement>('[role="list"]');
    if (!el) return;
    let stuck = true;
    let userAt = -Infinity;
    const pinned = { height: 0, client: 0 };
    const toBottom = (): void => {
      el.scrollTop = el.scrollHeight;
      pinned.height = el.scrollHeight;
      pinned.client = el.clientHeight;
    };
    const follow = (): void => {
      if (stuck) toBottom();
    };
    const onUser = (): void => {
      userAt = performance.now();
    };
    const onScroll = (): void => {
      stuck = stuckAfterScroll({
        stuck,
        gap: el.scrollHeight - el.scrollTop - el.clientHeight,
        height: el.scrollHeight,
        client: el.clientHeight,
        pinned,
        userRecent: performance.now() - userAt < USER_MS,
      });
      if (stuck) follow();
      setAway(!stuck);
    };
    pinRef.current = () => {
      stuck = true;
      toBottom();
      setAway(false);
    };

    const ro = new ResizeObserver(follow);
    ro.observe(el);
    for (const c of el.children) ro.observe(c);
    const mo = new MutationObserver((records) => {
      for (const r of records)
        for (const n of r.addedNodes)
          if (n.parentNode === el && n instanceof Element) ro.observe(n);
      follow();
    });
    mo.observe(el, { childList: true, subtree: true, characterData: true });

    el.addEventListener('scroll', onScroll, { passive: true });
    const inputs = ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const;
    for (const t of inputs) el.addEventListener(t, onUser, { passive: true });
    toBottom();
    return () => {
      ro.disconnect();
      mo.disconnect();
      el.removeEventListener('scroll', onScroll);
      for (const t of inputs) el.removeEventListener(t, onUser);
      pinRef.current = () => undefined;
    };
  }, [boxRef]);

  const pin = React.useCallback(() => {
    pinRef.current();
  }, []);
  return { away, pin };
}
