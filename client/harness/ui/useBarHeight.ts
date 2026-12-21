import React from 'react';

/** A bar over the page and its height, so what scrolls under it can start below it. */
export function useBarHeight(enabled = true): {
  ref: React.RefObject<HTMLDivElement | null>;
  height: number;
} {
  const ref = React.useRef<HTMLDivElement>(null);
  const [height, setHeight] = React.useState(0);
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!enabled || el === null) return undefined;
    const read = (): void => {
      setHeight(el.offsetHeight);
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, [enabled]);
  return { ref, height };
}
