import React from 'react';
import { Button, Overlay, Pressable } from 'ugly-app/client';
import { GlassTabs } from './GlassTabs';
import { ImageViewer } from './ImageViewer';
import {
  chooseDrawing,
  type Drawings,
  type LayoutChoice,
} from './markdownDiagram';
import { SANS, themeVars, useHarnessMode, v } from './theme';

function useDrawing(drawings: Drawings, layout: LayoutChoice, inline: boolean) {
  const ref = React.useRef<HTMLSpanElement>(null);
  const [size, resize] = React.useState({ width: 0, height: 0 });
  React.useLayoutEffect(() => {
    const host = ref.current;
    if (!host || !drawings.alternate) return;
    const measure = () => {
      resize({
        width: host.clientWidth,
        height: inline ? window.innerHeight * 0.6 : host.clientHeight - 46,
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('resize', measure);
      observer.disconnect();
    };
  }, [inline, drawings.alternate]);
  return {
    ref,
    drawing: chooseDrawing(drawings, layout, size.width, size.height),
  };
}

const anchor = { kind: 'viewport' } as const;
function MediaPopup({
  drawings,
  alt,
  download,
  video,
  close,
}: {
  drawings: Drawings;
  alt: string;
  download?: string;
  video?: HTMLVideoElement;
  close: () => void;
}) {
  const mode = useHarnessMode();
  const [layout, choose] = React.useState<LayoutChoice>('auto');
  const { ref, drawing } = useDrawing(drawings, layout, false);
  const [compact, setCompact] = React.useState(window.innerWidth < 700);
  React.useEffect(() => {
    const update = () => {
      setCompact(window.innerWidth < 700);
    };
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('resize', update);
    };
  }, []);
  return (
    <Overlay
      open
      anchor={anchor}
      layer="modal"
      modal
      role="dialog"
      aria-label={alt || 'Media preview'}
      data-id="media-popup"
      padding={0}
      dismissOn={{ outside: true, escape: true }}
      onDismiss={close}
    >
      <div
        style={{
          ...themeVars(mode),
          background: v('bg'),
          color: v('text'),
          fontFamily: SANS,
          borderRadius: compact ? 0 : 16,
          boxShadow: '0 12px 64px #0004',
          border: '1px solid ' + v('line'),
          boxSizing: 'border-box',
          width: compact ? '100vw' : '94vw',
          height: compact ? '100dvh' : '92dvh',
          padding:
            'max(10px,var(--safe-area-inset-top)) max(10px,var(--safe-area-inset-right)) max(10px,var(--safe-area-inset-bottom)) max(10px,var(--safe-area-inset-left))',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <strong
            style={{
              flex: 1,
              whiteSpace: 'nowrap',
              textOverflow: 'ellipsis',
              overflow: 'hidden',
            }}
          >
            {alt || 'Media preview'}
          </strong>
          <a
            data-id="media-download"
            href={drawing.src}
            download={download ?? true}
            rel="noopener noreferrer"
            target="_blank"
            style={{ color: v('accent'), fontSize: 14 }}
          >
            Download
          </a>
          <Button
            data-id="media-close"
            aria-label="Close preview"
            variant="ghost"
            onClick={close}
          >
            ✕
          </Button>
        </div>
        {drawings.alternate && (
          <div
            style={{
              alignSelf: 'center',
              width: 'min(100%, 520px)',
              flexShrink: 0,
            }}
          >
            <GlassTabs<LayoutChoice>
              showTrack
              idPrefix="media-layout-"
              ariaLabel="Diagram layout"
              selected={layout}
              onSelect={choose}
              tabs={[
                { key: 'auto', label: 'Auto' },
                { key: 'original', label: 'Original' },
                { key: 'vertical', label: 'Vertical' },
                { key: 'horizontal', label: 'Horizontal' },
              ]}
            />
          </div>
        )}
        <span ref={ref} style={{ flex: 1, minHeight: 0, display: 'block' }}>
          <ImageViewer
            key={drawing === drawings.original ? 'original' : 'alternate'}
            id="media-zoom"
            src={drawing.src}
            alt={alt}
            video={video}
            diagram={download?.endsWith('.svg')}
            naturalWidth={drawing.width}
          />
        </span>
      </div>
    </Overlay>
  );
}

export function InlineImage({
  drawings,
  download,
  id,
  ...image
}: React.ImgHTMLAttributes<HTMLImageElement> & {
  id?: string;
  src?: string;
  alt: string;
  drawings?: Drawings;
  download?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const variants = drawings ?? { original: { src: image.src ?? '' } };
  const { ref, drawing } = useDrawing(variants, 'auto', true);
  const img = (
    <img
      {...image}
      src={drawing.src}
      style={{
        ...image.style,
        ...(drawings
          ? ({
              display: 'block',
              width: 'auto',
              maxWidth: '100%',
              height: 'auto',
              maxHeight: '60dvh',
              objectFit: 'contain',
              margin: '0 auto',
            } as const)
          : {}),
      }}
    />
  );
  const label = 'Enlarge ' + (image.alt || 'image');
  return (
    <>
      <span
        ref={ref}
        style={{ display: drawings ? 'block' : 'inline', minWidth: 0 }}
      >
        {download && !drawings ? (
          <a
            data-id={id}
            aria-label={label}
            aria-haspopup="dialog"
            style={{
              cursor: 'zoom-in',
              display: 'inline-block',
              minWidth: 24,
              minHeight: 24,
              maxWidth: '100%',
            }}
            href={drawing.src}
            download={download}
            onClick={(event) => {
              if (
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              )
                return;
              event.preventDefault();
              setOpen(true);
            }}
          >
            {img}
          </a>
        ) : (
          <Pressable
            as="button"
            data-id={id ?? 'media-enlarge'}
            aria-label={label}
            aria-haspopup="dialog"
            onPress={() => {
              setOpen(true);
            }}
            style={{
              display: drawings ? 'block' : 'inline-block',
              maxWidth: '100%',
              background: 'none',
              border: 0,
              padding: 0,
              margin: drawings ? '0 auto' : 0,
              cursor: 'zoom-in',
              verticalAlign: 'middle',
            }}
          >
            {img}
          </Pressable>
        )}
      </span>
      {open && (
        <MediaPopup
          drawings={variants}
          alt={image.alt}
          download={download}
          close={() => {
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

export function InlineVideo({
  src,
  alt,
  id = 'inline-video',
}: {
  src: string;
  alt: string;
  id?: string;
}) {
  const ref = React.useRef<HTMLVideoElement>(null);
  const [open, setOpen] = React.useState(false);
  const expand = () => {
    setOpen(true);
  };
  return (
    <span
      style={{
        display: 'inline-flex',
        flexDirection: 'column',
        maxHeight: '100%',
        maxWidth: '100%',
        alignItems: 'center',
      }}
    >
      <video
        ref={ref}
        data-id={id}
        aria-label={alt}
        controls
        onClick={(event) => {
          // Keep the native scrubber and playback controls interactive.
          if (
            event.clientY <
            event.currentTarget.getBoundingClientRect().bottom - 48
          ) {
            event.preventDefault();
            expand();
          }
        }}
        playsInline
        src={src}
        style={{ maxWidth: '100%', maxHeight: '60dvh', minHeight: 0 }}
      />
      <Button
        data-id="video-expand"
        aria-label="Enlarge video"
        variant="ghost"
        onClick={expand}
      >
        Enlarge video
      </Button>
      {open && ref.current && (
        <MediaPopup
          drawings={{ original: { src } }}
          video={ref.current}
          alt={alt}
          close={() => {
            setOpen(false);
          }}
        />
      )}
    </span>
  );
}
