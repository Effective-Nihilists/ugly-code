import React from 'react';
import { Button } from 'ugly-app/client';
import { v } from './theme';

interface Point {
  x: number;
  y: number;
}
const origin = { x: 0, y: 0 };
const fit = { ...origin, scale: 1 };
const limit = (value: number, bound: number) =>
  Math.min(bound, Math.max(-bound, value));

/** Keep the point under the fingers stationary as their span changes. */
function gesture(points: Map<number, Point>) {
  const [a, b] = [...points.values()];
  if (points.size === 1) return { center: a, span: 1 };
  return {
    center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    span: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
  };
}

export function ImageViewer({
  src,
  alt,
  id,
  video,
  diagram,
  naturalWidth,
}: {
  src: string;
  alt: string;
  id: string;
  video?: HTMLVideoElement;
  diagram?: boolean;
  naturalWidth?: number;
}) {
  const viewport = React.useRef<HTMLDivElement>(null);
  const image = React.useRef<HTMLImageElement>(null);
  const player = React.useRef<HTMLVideoElement>(null);
  React.useLayoutEffect(() => {
    const large = player.current;
    if (!large || !video) return;
    const transfer = (from: HTMLVideoElement, to: HTMLVideoElement) => {
      const playing = !from.paused;
      from.pause();
      if (from.currentTime !== to.currentTime)
        to.currentTime = from.currentTime;
      to.muted = from.muted;
      to.playbackRate = from.playbackRate;
      if (playing)
        void to.play().catch(() => {
          /* User can resume manually. */
        });
    };
    transfer(video, large);
    return () => {
      transfer(large, video);
    };
  }, [video]);
  const pointers = React.useRef(new Map<number, Point>());
  const [view, setView] = React.useState(fit);
  const point = (event: MouseEvent | React.PointerEvent) => {
    const box = viewport.current!.getBoundingClientRect();
    return {
      x: event.clientX - box.left - box.width / 2,
      y: event.clientY - box.top - box.height / 2,
    };
  };
  const move = React.useCallback((factor: number, from = origin, to = from) => {
    const area = viewport.current;
    const img = image.current ?? player.current;
    if (!area || !img) return;
    const w = area.clientWidth,
      h = area.clientHeight;
    const iw = img.offsetWidth,
      ih = img.offsetHeight;
    setView((old) => {
      const scale = Math.min(8, Math.max(0.25, old.scale * factor));
      const ratio = scale / old.scale;
      return {
        scale,
        x: limit(
          to.x + (old.x - from.x) * ratio,
          Math.max(0, (iw * scale - w) / 2),
        ),
        y: limit(
          to.y + (old.y - from.y) * ratio,
          Math.max(0, (ih * scale - h) / 2),
        ),
      };
    });
  }, []);
  React.useEffect(() => {
    const area = viewport.current!;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      move(Math.exp(-event.deltaY * 0.01), point(event));
    };
    const resize = new ResizeObserver(() => {
      move(1);
    });
    resize.observe(area);
    area.addEventListener('wheel', wheel, { passive: false });
    return () => {
      resize.disconnect();
      area.removeEventListener('wheel', wheel);
    };
  }, [move]);
  const release = (event: React.PointerEvent) => {
    pointers.current.delete(event.pointerId);
  };
  const percent = Math.round(view.scale * 100);
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        minHeight: 0,
        gap: 6,
      }}
    >
      <div
        data-id="image-viewport"
        ref={viewport}
        style={{
          display: 'grid',
          gridTemplate: 'minmax(0,1fr) / minmax(0,1fr)',
          placeItems: 'center',
          flex: 1,
          minHeight: 0,
          overflow: 'clip',
          touchAction: 'none',
          userSelect: 'none',
          cursor: view.scale > 1 ? 'grab' : 'zoom-in',
          background: v('bg'),
          borderRadius: 8,
        }}
        onDoubleClick={(e) => {
          if (view.scale > 1) setView(fit);
          else move(2, point(e.nativeEvent));
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          if (
            e.target === player.current &&
            e.clientY > player.current.getBoundingClientRect().bottom - 48
          )
            return;
          e.currentTarget.setPointerCapture(e.pointerId);
          pointers.current.set(e.pointerId, point(e));
        }}
        onPointerMove={(e) => {
          const active = pointers.current;
          if (!active.has(e.pointerId)) return;
          const before = gesture(active);
          active.set(e.pointerId, point(e));
          const after = gesture(active);
          move(after.span / before.span, before.center, after.center);
        }}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={release}
      >
        {video ? (
          <video
            ref={player}
            src={src}
            data-id={id}
            aria-label={alt}
            playsInline
            controls
            style={{
              maxWidth: '100%',
              maxHeight: '100%',
              transform: `translate(${view.x}px,${view.y}px) scale(${view.scale})`,
            }}
          />
        ) : (
          <img
            ref={image}
            src={src}
            alt={alt}
            data-id={id}
            referrerPolicy="no-referrer"
            draggable={false}
            style={{
              maxWidth: '100%',
              maxHeight: '100%',
              pointerEvents: 'none',
              background: diagram
                ? 'transparent'
                : 'repeating-conic-gradient(#8884 0% 25%, transparent 0% 50%) 50% / 16px 16px',
              transform: `translate(${view.x}px,${view.y}px) scale(${view.scale})`,
            }}
          />
        )}
      </div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 4,
          flexShrink: 0,
        }}
      >
        <Button
          data-id="image-zoom-out"
          aria-label="Zoom out"
          variant="ghost"
          disabled={percent <= 25}
          onClick={() => {
            move(0.8);
          }}
          style={{ width: 40, height: 40, fontSize: 20 }}
        >
          −
        </Button>
        <input
          data-id="image-scale"
          aria-label="Image size"
          aria-valuetext={String(percent) + '%'}
          type="range"
          min={25}
          max={800}
          step={1}
          value={percent}
          onChange={(e) => {
            move(Number(e.target.value) / (100 * view.scale));
          }}
          style={{
            accentColor: v('accent'),
            minWidth: 0,
            width: 'min(25vw, 160px)',
            flexShrink: 1,
          }}
        />
        <Button
          data-id="image-zoom-in"
          aria-label="Zoom in"
          variant="ghost"
          disabled={percent >= 800}
          onClick={() => {
            move(1.25);
          }}
          style={{ width: 40, height: 40, fontSize: 20 }}
        >
          +
        </Button>
        <span
          style={{
            fontSize: 12,
            fontVariantNumeric: 'tabular-nums',
            width: 40,
            color: v('muted'),
          }}
        >
          {percent}%
        </span>
        {naturalWidth && (
          <Button
            data-id="image-natural"
            aria-label="Natural size"
            variant="ghost"
            style={{ height: 40, padding: 4 }}
            onClick={() => {
              const width = image.current?.offsetWidth;
              if (width) move(naturalWidth / width / view.scale);
            }}
          >
            1:1
          </Button>
        )}
        <Button
          data-id="image-fit"
          aria-label="Fit image"
          variant="ghost"
          onClick={() => {
            setView(fit);
          }}
          style={{ height: 40 }}
        >
          Fit
        </Button>
      </div>
    </div>
  );
}
