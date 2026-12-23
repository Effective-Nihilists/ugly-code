// Keep a chat list pinned to its bottom while the reader is there, and let go
// when they scroll up. Following used to run only on DOM mutations inside the
// list, with "at the bottom" measured against the window's height instead of
// the list's. So anything that changed the list's size without a mutation in
// it (the view getting shorter as the composer grows or the window resizes, an
// image or font loading, a scroll event racing new content) left the view
// above the latest message. Here a ResizeObserver on the list and every row,
// plus a MutationObserver, follow every size change, and a scroll away from
// the bottom lets go as soon as the view moved up from where we put it (so a
// late scroll event from our own pin, after more content arrived, does not).
// A finger moves the view a few px per event, so "near the bottom" must never
// pull it back: that made scrolling up on a phone impossible.
import React from 'react';

/** Scrolling down to within this many px of the bottom follows again. */
export const STICK_PX = 24;
/** Sub-pixel rounding: this close is the bottom itself. */
const AT_BOTTOM_PX = 2;
export interface ScrollFacts {
  stuck: boolean;
  /** px from the bottom now. */
  gap: number;
  /** scrollTop now, and where we last put it when pinning. */
  top: number;
  pinnedTop: number;
  /** scrollTop at the previous scroll event: which way the reader is going. */
  lastTop: number;
}

/**
 * Whether the list stays pinned after a scroll event. Content growing never
 * moves scrollTop, and our own pins put it at pinnedTop; so a scrollTop above
 * pinnedTop is the reader (wheel, scrollbar, a fling's momentum, a script).
 */
export function stuckAfterScroll(f: ScrollFacts): boolean {
  // Also when the view got taller or the content shorter: the browser moved us.
  if (f.gap <= AT_BOTTOM_PX) return true;
  if (f.stuck) return f.top >= f.pinnedTop - 1;
  return f.gap <= STICK_PX && f.top > f.lastTop;
}

export interface StickToBottom {
  measuring: boolean;
  /** The reader scrolled up: show "Jump to latest". */
  away: boolean;
  /** Scroll to the bottom and follow again (send, jump). */
  pin: () => void;
}

/** Keep a reading position on this history entry only when following an update. */
export function saveUpdatePosition(): void {
  const list = document.querySelector<HTMLElement>('[data-id="chat-list"]');
  if (!list) return;
  const top =
    list.scrollHeight - list.clientHeight - list.scrollTop > AT_BOTTOM_PX
      ? list.scrollTop
      : undefined;
  window.history.replaceState(
    { ...window.history.state, updateScrollTop: top },
    '',
  );
}

/** `boxRef` wraps the scrolling list (its first `[role="list"]` child). */
export function useStickToBottom(
  boxRef: React.RefObject<HTMLElement | null>,
  hasContent: boolean,
): StickToBottom {
  const [away, setAway] = React.useState(false);
  const pinRef = React.useRef<() => void>(() => undefined);

  const [measured, setMeasured] = React.useState(false);
  const opening = React.useRef(true);
  // The first snapshot may arrive after mount. Keep the initial pin instant
  // while the virtual rows and composer replace their height estimates.
  React.useLayoutEffect(() => {
    const el = boxRef.current?.querySelector<HTMLElement>('[role="list"]');
    if (!el || !hasContent || !opening.current) return;
    let height = -1;
    let stable = 0;
    // A live turn may be growing on every frame when we attach.
    let framesLeft = 12;
    const measure = () => {
      const next = el.scrollHeight - el.clientHeight;
      stable = next === height ? stable + 1 : 0;
      height = next;
      if (stable >= 2 || --framesLeft === 0) {
        opening.current = false;
        setMeasured(true);
      } else pending = requestAnimationFrame(measure);
    };
    let pending = requestAnimationFrame(measure);
    return () => {
      cancelAnimationFrame(pending);
    };
  }, [boxRef, hasContent]);

  React.useLayoutEffect(() => {
    const el = boxRef.current?.querySelector<HTMLElement>('[role="list"]');
    if (!el) return;
    let stuck = true;
    let pinnedTop = 0;
    let lastTop = 0;
    // Moving the view under a finger cancels the reader's drag.
    let touching = false;
    const gapNow = (): number =>
      el.scrollHeight - el.scrollTop - el.clientHeight;
    const toBottom = (): void => {
      el.scrollTop = el.scrollHeight;
      pinnedTop = el.scrollTop;
      lastTop = pinnedTop;
    };
    // Track a moving target instead of restarting a smooth scroll per token.
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    let previous = 0;
    const canFollow = () =>
      stuck &&
      !touching &&
      !(el.scrollTop < pinnedTop - 1 && gapNow() > AT_BOTTOM_PX);
    const step = (now: number): void => {
      frame = 0;
      if (!canFollow()) return;
      const gap = gapNow();
      if (gap <= AT_BOTTOM_PX || reduced.matches) {
        toBottom();
        return;
      }
      const elapsed = Math.max(1, now - previous);
      previous = now;
      el.scrollTop += Math.max(1, gap * (1 - Math.exp(-elapsed / 60)));
      pinnedTop = lastTop = el.scrollTop;
      if (gapNow() > 0) frame = requestAnimationFrame(step);
    };
    const follow = (): void => {
      if (!canFollow() || frame) return;
      if (opening.current || gapNow() <= AT_BOTTOM_PX || reduced.matches) {
        toBottom();
        return;
      }
      previous = performance.now();
      frame = requestAnimationFrame(step);
    };
    const onScroll = (): void => {
      const top = el.scrollTop;
      stuck = stuckAfterScroll({
        stuck,
        gap: gapNow(),
        top,
        pinnedTop,
        lastTop,
      });
      lastTop = top;
      if (stuck && gapNow() > AT_BOTTOM_PX) follow();
      setAway(!stuck);
    };
    const onTouchStart = (): void => {
      touching = true;
    };
    const onTouchEnd = (e: TouchEvent): void => {
      if (e.touches.length > 0) return;
      touching = false;
      if (gapNow() > AT_BOTTOM_PX) follow();
    };
    pinRef.current = () => {
      stuck = true;
      toBottom();
      setAway(false);
    };

    const ro = new ResizeObserver(follow);
    ro.observe(el);
    for (const c of el.children) ro.observe(c, { box: 'border-box' });
    const mo = new MutationObserver((records) => {
      for (const r of records)
        for (const n of r.addedNodes)
          if (n.parentNode === el && n instanceof Element)
            ro.observe(n, { box: 'border-box' });
      follow();
    });
    mo.observe(el, { childList: true, subtree: true, characterData: true });

    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });
    const historyEntry = window.history.state as {
      updateScrollTop?: unknown;
    } | null;
    const top = historyEntry?.updateScrollTop;
    if (typeof top === 'number' && el.scrollHeight - el.clientHeight > top) {
      el.scrollTop = top;
      lastTop = el.scrollTop;
      stuck = false;
      setAway(true);
    } else toBottom();
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      mo.disconnect();
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      pinRef.current = () => undefined;
    };
  }, [boxRef]);

  const pin = React.useCallback(() => {
    pinRef.current();
  }, []);
  return { away, pin, measuring: hasContent && !measured };
}
