import { elementScroll } from '@tanstack/virtual-core';
import React from 'react';
import { useVirtualizer } from '../../studio/common/hooks/useVirtualizer';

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
}: {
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
