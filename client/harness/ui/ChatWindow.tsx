import { elementScroll } from '@tanstack/virtual-core';
import React from 'react';
import { useVirtualizer } from '../../studio/common/hooks/useVirtualizer';

export const MESSAGE_INSET = 22;

/** Keep a stable scroll element while switching between search, live and saved
 * history. The virtualizer anchors prepends by message ID and corrects estimates
 * as variable-height rows mount. The composer owns following the newest turn. */
export function ChatWindow<T extends { id: string }>({
  data,
  measuring,
  away,
  top,
  bottom,
  renderItem,
  onEarlier,
  previousMessage,
  isMessage,
}: {
  previousMessage: React.Ref<() => void>;
  isMessage: (row: T) => boolean;
  measuring: boolean;
  away: boolean;
  data: readonly T[];
  top: React.ReactNode;
  bottom: React.ReactNode;
  renderItem: (row: { item: T }) => React.ReactNode;
  onEarlier: (() => void) | undefined;
}) {
  const list = React.useRef<HTMLDivElement>(null);
  const header = React.useRef<HTMLDivElement>(null);
  const [offset, setOffset] = React.useState(0);
  React.useLayoutEffect(() => {
    const el = header.current;
    if (!el) return;
    const measure = () => {
      setOffset(el.offsetHeight);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, []);
  const key = React.useCallback((i: number) => data[i].id, [data]);
  // ResizeObserver can correct a row before React paints its new offset.
  // Commit both in the same frame and preserve wheel movement in between.
  const adjustment = React.useRef<{ delta: number } | null>(null);
  const short = data.length <= 60;
  const virtual = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    getScrollElement: () => list.current,
    count: data.length,
    getItemKey: key,
    estimateSize: () => 120,
    overscan: 10,
    paddingStart: offset,
    anchorTo: 'end',
    // Do not fight the list's bottom follower when an estimate shrinks.
    scrollToFn: (position, options, instance) => {
      if (!away) return;
      if (options.adjustments && !short) {
        adjustment.current = { delta: options.adjustments };
        return;
      }
      elementScroll(position, options, instance);
    },
  });
  const rows = virtual.getVirtualItems();
  // The bottom follower animates new text. A remeasurement above the viewport
  // isn't new text: offset the first visible row's displacement before paint,
  // or the entire conversation jumps down and then animates back into place.
  const previousRows = React.useRef<typeof rows>([]);
  React.useLayoutEffect(() => {
    const before = previousRows.current;
    previousRows.current = away || short ? [] : rows;
    const el = list.current;
    if (!el || away || short || before === rows || !before.length) return;
    const top = el.scrollTop;
    const anchor = before.find((row) => row.end > top);
    if (!anchor) return;
    const current = rows.find((row) => row.key === anchor.key);
    // The browser already clamps scrollTop when a pinned list shrinks.
    if (current && current.start > anchor.start) {
      el.scrollTop = top + current.start - anchor.start;
    }
  }, [rows, away, short]);
  const animation = React.useRef<{
    frame: number;
    from: number;
    to: number;
    written: number;
  } | null>(null);
  const cancelJump = React.useCallback(() => {
    if (animation.current) cancelAnimationFrame(animation.current.frame);
    animation.current = null;
  }, []);
  React.useLayoutEffect(() => {
    if (!away) cancelJump();
    return cancelJump;
  }, [away, cancelJump]);
  const correction = adjustment.current;
  React.useLayoutEffect(() => {
    if (!correction) return;
    if (away && !short && list.current) {
      list.current.scrollTop += correction.delta;
      // A virtual row measured above the viewport shifts both endpoints.
      const active = animation.current;
      if (active) {
        active.from += correction.delta;
        active.to += correction.delta;
        active.written = list.current.scrollTop;
      }
    }
    if (adjustment.current === correction) adjustment.current = null;
    else if (adjustment.current) adjustment.current.delta -= correction.delta;
  });
  // Layout can settle after a jump (for example when the composer loses
  // focus). Keep stepping past the last target until the reader moves.
  const lastJump = React.useRef<{ key: string; top: number } | null>(null);
  React.useImperativeHandle(previousMessage, () => () => {
    const el = list.current;
    if (!el) return;
    const prior = lastJump.current;
    // Repeated clicks step from the requested destination even mid-scroll.
    const origin = animation.current?.to ?? el.scrollTop;
    const skip =
      prior && Math.abs(origin - prior.top) < 2 ? prior.key : undefined;
    const jump = (key: string, top: number) => {
      cancelJump();
      const to = Math.max(0, top);
      lastJump.current = { key, top: to };
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        el.scrollTop = to;
        return;
      }
      const start = performance.now();
      const move = { frame: 0, from: el.scrollTop, to, written: el.scrollTop };
      animation.current = move;
      const step = (now: number) => {
        if (Math.abs(el.scrollTop - move.written) > 1) {
          cancelJump();
          return;
        }
        const progress = Math.min(1, Math.max(0, (now - start) / 280));
        el.scrollTop = move.to + (move.from - move.to) * (1 - progress) ** 3;
        move.written = el.scrollTop;
        if (progress < 1) move.frame = requestAnimationFrame(step);
        else {
          animation.current = null;
          lastJump.current = { key, top: el.scrollTop };
        }
      };
      move.frame = requestAnimationFrame(step);
    };
    const box = el.getBoundingClientRect();
    const overlap =
      parseFloat(getComputedStyle(el).getPropertyValue('--chat-overlap')) || 0;
    const center = (box.height - overlap) / 2;
    // The streaming reply and pending sends live outside the virtual rows.
    for (const node of Array.from(
      el.querySelectorAll<HTMLElement>(
        '[data-id="outgoing-message"],[data-id="streaming-text"]',
      ),
    ).reverse()) {
      const delta = node.getBoundingClientRect().top - box.top - center;
      const key = node.dataset.messageKey ?? 'streaming';
      if (key !== skip && el.scrollTop + delta < origin - 2) {
        jump(key, el.scrollTop + delta);
        return;
      }
    }
    // Use the measured start, including for an unmounted message above a
    // long group of tools. Ignore rounding around the previous jump target.
    const midpoint = origin + center;
    const index =
      virtual.getVirtualItemForOffset(midpoint)?.index ?? data.length - 1;
    for (let i = index; i >= 0; i--) {
      const key = 'row:' + data[i].id;
      if (key === skip || !isMessage(data[i])) continue;
      const row = el.querySelector<HTMLElement>(
        `[role="listitem"][data-index="${i}"]`,
      );
      const start = row
        ? row.getBoundingClientRect().top - box.top + el.scrollTop
        : virtual.measurementsCache[i].start;
      if (start + MESSAGE_INSET >= midpoint - 2) continue;
      jump(key, start + MESSAGE_INSET - center);
      return;
    }
    if (origin > 0) jump('start', 0);
    else onEarlier?.();
  });
  const previous = React.useRef(0);
  return (
    <div
      ref={list}
      role="list"
      data-id="chat-list"
      style={{
        height: '100%',
        width: '100%',
        visibility: measuring ? 'hidden' : undefined,
        overflowX: 'hidden',
        overflowY: 'auto',
        scrollbarWidth: 'none',
        overflowAnchor: 'none',
      }}
      onWheel={cancelJump}
      onTouchStart={cancelJump}
      onScroll={(e) => {
        const el = e.currentTarget;
        const up = el.scrollTop < previous.current;
        previous.current = el.scrollTop;
        if (up && el.scrollTop < 180 && el.scrollHeight > el.clientHeight + 24)
          onEarlier?.();
      }}
    >
      <div ref={header}>{top}</div>
      {short ? (
        <div>
          {data.map((item, index) => (
            <div
              role="listitem"
              key={item.id}
              data-index={index}
              ref={virtual.measureElement}
            >
              {renderItem({ item })}
            </div>
          ))}
        </div>
      ) : (
        <div
          style={{
            height: Math.max(0, virtual.getTotalSize() - offset),
            position: 'relative',
          }}
        >
          {rows.map((r) => (
            <div
              role="listitem"
              aria-posinset={r.index + 1}
              aria-setsize={data.length}
              key={r.key}
              ref={virtual.measureElement}
              data-index={r.index}
              style={{
                position: 'absolute',
                left: 0,
                top: 0,
                width: '100%',
                transform: 'translateY(' + String(r.start - offset) + 'px)',
              }}
            >
              {renderItem({ item: data[r.index] })}
            </div>
          ))}
        </div>
      )}
      {bottom}
    </div>
  );
}
