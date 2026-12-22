import React from 'react';

// Three cuts of ink, widening toward the leading edge. The SVG stays fixed
// so the rotating artwork never changes a row's bounds or its hit target.
export function ActivitySpinner({
  size = 14,
  color = 'currentColor',
  label,
}: {
  size?: number;
  color?: string;
  label?: string;
}) {
  const ring = React.useRef<SVGGElement>(null);
  React.useLayoutEffect(() => {
    const node = ring.current;
    if (!node?.animate) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let rotation: Animation | undefined;
    function sync() {
      rotation?.cancel();
      if (reduced.matches || !node) return;
      rotation = node.animate(
        [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }],
        { duration: 1200, iterations: Infinity },
      );
      // Use the origin of the document timeline, even for late mounts.
      rotation.startTime = 0;
    }
    sync();
    reduced.addEventListener('change', sync);
    return () => {
      reduced.removeEventListener('change', sync);
      rotation?.cancel();
    };
  }, []);
  return (
    <svg
      className="activity-spinner"
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? 'img' : undefined}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      style={{ stroke: color, display: 'block', flexShrink: 0 }}
    >
      <g ref={ring} style={{ transformOrigin: '12px 12px' }}>
        <path
          d="M20.46 15.08A9 9 0 0 1 15.08 20.46"
          strokeWidth="2"
          opacity=".4"
        />
        <path d="M12 21A9 9 0 0 1 3 12" strokeWidth="3" opacity=".7" />
        <path d="M3.54 8.92A9 9 0 0 1 21 12" strokeWidth="4" />
      </g>
    </svg>
  );
}
