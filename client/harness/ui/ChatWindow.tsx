import { elementScroll } from '@tanstack/virtual-core';
import React from 'react';
import { useVirtualizer } from '../../studio/common/hooks/useVirtualizer';

export const MESSAGE_INSET = 22;

/** Keep a stable scroll element while switching between search, live and saved
 * history. The virtualizer anchors prepends by message ID and corrects estimates
 * as variable-height rows mount. The composer owns following the newest turn. */
export function ChatWindow<T extends { id: string }>({
  data,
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
  const correction = adjustment.current;
  React.useLayoutEffect(() => {
    if (!correction) return;
    if (away && !short && list.current)
      list.current.scrollTop += correction.delta;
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
    const skip =
      prior && Math.abs(el.scrollTop - prior.top) < 2 ? prior.key : undefined;
    const jump = (key: string, top: number) => {
      el.scrollTop = Math.max(0, top);
      lastJump.current = { key, top: el.scrollTop };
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
      if (key !== skip && delta < -2) {
        jump(key, el.scrollTop + delta);
        return;
      }
    }
    // Use the measured start, including for an unmounted message above a
    // long group of tools. Ignore rounding around the previous jump target.
    const midpoint = el.scrollTop + center;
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
    if (el.scrollTop > 0) el.scrollTop = 0;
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
        overflowX: 'hidden',
        overflowY: 'auto',
        scrollbarWidth: 'none',
        overflowAnchor: 'none',
      }}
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
