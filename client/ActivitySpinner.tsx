import React from 'react';

// The chevrons exchange places around a stationary point. Each half-turn
// ends on the same glyph, so the loop has no visible reset.
export function ActivitySpinner({
  size = 14,
  color = 'currentColor',
  label,
}: {
  size?: number;
  color?: string;
  label?: string;
}) {
  const brackets = React.useRef<SVGGElement>(null);
  React.useLayoutEffect(() => {
    const node = brackets.current;
    if (!node?.animate) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let rotation: Animation | undefined;
    function sync() {
      rotation?.cancel();
      if (reduced.matches || !node) return;
      rotation = node.animate(
        [
          { transform: 'rotate(0deg)', easing: 'cubic-bezier(.65,0,.25,1)' },
          { transform: 'rotate(180deg)', offset: 0.8 },
          { transform: 'rotate(180deg)' },
        ],
        { duration: 1100, iterations: Infinity },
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
      <g ref={brackets} style={{ transformOrigin: '12px 12px' }}>
        <path
          d="M8.5 4.5 2.5 12l6 7.5M15.5 4.5l6 7.5-6 7.5"
          strokeWidth="3.25"
        />
      </g>
      <path d="M10 10h4v4h-4z" style={{ fill: color }} stroke="none" />
    </svg>
  );
}
