// Keep a chat list pinned to its bottom while the reader is there, and let go
// when they scroll up. Following used to run only on DOM mutations inside the
// list, with "at the bottom" measured against the window's height instead of
// the list's. So anything that changed the list's size without a mutation in
// it (the view getting shorter as the composer grows or the window resizes, an
// image or font loading, a scroll event racing new content) left the view
// above the latest message. Here a ResizeObserver on the list and every row,
// plus a MutationObserver, follow every size change, and a scroll away from
// the bottom only lets go when the view moved up from where we put it (so a
// late scroll event from our own pin, after more content arrived, does not).
import React from 'react';

/** Within this many px of the bottom counts as at the bottom. */
export const STICK_PX = 80;
export interface ScrollFacts {
  stuck: boolean;
  /** px from the bottom now. */
  gap: number;
  /** scrollTop now, and where we last put it when pinning. */
  top: number;
  pinnedTop: number;
}

/**
 * Whether the list stays pinned after a scroll event. Content growing never
 * moves scrollTop, and our own pins put it at pinnedTop; so a scrollTop above
 * pinnedTop is the reader (wheel, scrollbar, a fling's momentum, a script).
 */
export function stuckAfterScroll(f: ScrollFacts): boolean {
  if (f.gap <= STICK_PX) return true;
  if (!f.stuck) return false;
  return f.top >= f.pinnedTop - 1;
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
    let pinnedTop = 0;
    const toBottom = (): void => {
      el.scrollTop = el.scrollHeight;
      pinnedTop = el.scrollTop;
    };
    const follow = (): void => {
      if (stuck) toBottom();
    };
    const onScroll = (): void => {
      stuck = stuckAfterScroll({
        stuck,
        gap: el.scrollHeight - el.scrollTop - el.clientHeight,
        top: el.scrollTop,
        pinnedTop,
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
    toBottom();
    return () => {
      ro.disconnect();
      mo.disconnect();
      el.removeEventListener('scroll', onScroll);
      pinRef.current = () => undefined;
    };
  }, [boxRef]);

  const pin = React.useCallback(() => {
    pinRef.current();
  }, []);
  return { away, pin };
}
