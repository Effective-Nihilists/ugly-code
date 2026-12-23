import React from 'react';
import { Button } from 'ugly-app/client';
import { ImageViewer } from './ImageViewer';
import {
  embeddedImage,
  inspectUgm,
  readUgmMesh,
  type UgmMesh,
} from '../native/ugmModel';
import { createRenderer } from './ugmRenderer';
import { v } from './theme';

const initial = { yaw: -0.35, pitch: 0.17, zoom: 1 };
type Model = ReturnType<typeof inspectUgm>;
function message(err: unknown) {
  return err instanceof Error ? err.message : 'Cannot display this model.';
}

function Scene({ file, index }: { file: Model; index: number }) {
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const [error, setError] = React.useState('');
  const [mesh, setMesh] = React.useState<UgmMesh>();
  const [ready, setReady] = React.useState(false);
  const [camera, setCamera] = React.useState(initial);
  const draw = React.useRef<Awaited<ReturnType<typeof createRenderer>>>(null);
  const drag = React.useRef<{ x: number; y: number; id: number } | null>(null);
  const move = (dx: number, dy: number, scale = 1) => {
    setCamera((c) => ({
      yaw: c.yaw + dx,
      pitch: Math.max(-1.5, Math.min(1.5, c.pitch + dy)),
      zoom: Math.max(0.45, Math.min(4, c.zoom * scale)),
    }));
  };
  React.useEffect(() => {
    const el = canvas.current!;
    const abort = new AbortController();
    void (async () => {
      const geometry = await readUgmMesh(file, file.meshes[index]);
      abort.signal.throwIfAborted();
      setMesh(geometry);
      const render = await createRenderer(el, geometry, abort.signal, setError);
      abort.signal.throwIfAborted();
      draw.current = render;
      setReady(true);
    })().catch((e: unknown) => {
      if (!abort.signal.aborted) setError(message(e));
    });
    return () => {
      draw.current = null;
      abort.abort();
    };
  }, [file, index]);
  React.useEffect(() => {
    const el = canvas.current!;
    if (!ready || error) return;
    const render = () => draw.current?.(camera.yaw, camera.pitch, camera.zoom);
    const observer = new ResizeObserver(render);
    observer.observe(el);
    render();
    return () => {
      observer.disconnect();
    };
  }, [ready, camera, error]);
  return (
    <>
      <div style={{ position: 'relative', flex: 1, minHeight: 155 }}>
        <canvas
          ref={canvas}
          data-id="ugm-canvas"
          aria-label="3D model. Rotate with arrow keys and zoom with plus and minus."
          tabIndex={0}
          style={{
            position: 'absolute',
            width: '100%',
            height: '100%',
            touchAction: 'none',
            cursor: 'grab',
            borderRadius: 10,
          }}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (d?.id !== e.pointerId) return;
            move((e.clientX - d.x) * 0.01, (e.clientY - d.y) * 0.01);
            d.x = e.clientX;
            d.y = e.clientY;
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
          onWheel={(e) => {
            move(0, 0, Math.exp(-e.deltaY * 0.001));
          }}
          onDoubleClick={() => {
            setCamera(initial);
          }}
          onKeyDown={(e) => {
            switch (e.key) {
              case 'ArrowLeft':
                move(-0.18, 0);
                break;
              case 'ArrowRight':
                move(0.18, 0);
                break;
              case 'ArrowUp':
                move(0, 0.18);
                break;
              case 'ArrowDown':
                move(0, -0.18);
                break;
              case '+':
              case '=':
                move(0, 0, 1.2);
                break;
              case '-':
                move(0, 0, 1 / 1.2);
                break;
              case 'Home':
                setCamera(initial);
                break;
              default:
                return;
            }
            e.preventDefault();
            e.stopPropagation();
          }}
        />
        {(!ready || error) && (
          <div
            role="status"
            style={{
              position: 'absolute',
              inset: 0,
              display: 'grid',
              placeItems: 'center',
              padding: 12,
            }}
          >
            {error || 'Loading model…'}
          </div>
        )}
      </div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        {mesh && (
          <span data-id="ugm-stats" style={{ flex: 1 }}>
            {(mesh.indices.length / 3).toLocaleString()} triangles ·{' '}
            {mesh.texture ? 'Textured' : 'Geometry only'}
          </span>
        )}
        {ready && !error && (
          <>
            <Button
              data-id="ugm-out"
              aria-label="Zoom out"
              variant="secondary"
              onClick={() => {
                move(0, 0, 1 / 1.2);
              }}
            >
              −
            </Button>
            <Button
              data-id="ugm-in"
              aria-label="Zoom in"
              variant="secondary"
              onClick={() => {
                move(0, 0, 1.2);
              }}
            >
              +
            </Button>
            <Button
              data-id="ugm-reset"
              variant="secondary"
              onClick={() => {
                setCamera(initial);
              }}
            >
              Reset
            </Button>
          </>
        )}
      </div>
    </>
  );
}
function Texture({ file, index }: { file: Model; index: number }) {
  const [url, setUrl] = React.useState('');
  const [error, setError] = React.useState('');
  React.useEffect(() => {
    try {
      const src = URL.createObjectURL(embeddedImage(file, file.images[index]));
      setUrl(src);
      return () => {
        URL.revokeObjectURL(src);
      };
    } catch (e) {
      setError(message(e));
      return;
    }
  }, [file, index]);
  return url ? (
    <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
      <ImageViewer id="ugm-map" src={url} alt="Embedded material texture" />
    </div>
  ) : (
    <div role="status">{error}</div>
  );
}

export default function UgmViewer({ url }: { url: string }) {
  const [file, setFile] = React.useState<Model>();
  const [index, setIndex] = React.useState(0);
  const [map, setMap] = React.useState<number | null>(null);
  const [error, setError] = React.useState('');
  React.useEffect(() => {
    const abort = new AbortController();
    void fetch(url, { signal: abort.signal })
      .then((r) => r.arrayBuffer())
      .then((b) => {
        if (!abort.signal.aborted) setFile(inspectUgm(new Uint8Array(b)));
      })
      .catch((e: unknown) => {
        if (!abort.signal.aborted) setError(message(e));
      });
    return () => {
      abort.abort();
    };
  }, [url]);
  if (!file) return <div role="status">{error || 'Reading UGM…'}</div>;
  return (
    <div
      data-id="ugm-viewer"
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        minHeight: 240,
        gap: 10,
        fontSize: 13,
        color: v('muted'),
      }}
    >
      <div>
        UGM · {file.toc.length} chunks ·{' '}
        {Math.ceil(file.h.basePayloadLen / 1024)} KB base ·{' '}
        {Math.ceil(file.h.totalLen / 1024)} KB total
      </div>
      {(file.meshes.length > 1 || file.images.length > 0) && (
        <div style={{ display: 'flex', gap: 6, overflow: 'auto' }}>
          {file.meshes.map((m, i) => (
            <Button
              key={m.offset}
              data-id={`ugm-level-${i}`}
              aria-pressed={index === i && map === null}
              variant={index === i && map === null ? 'primary' : 'secondary'}
              onClick={() => {
                setMap(null);
                setIndex(i);
              }}
            >
              {file.meshes.length === 1
                ? 'Model'
                : `Mesh ${m.targetId} · LOD ${m.detailLevel}`}
            </Button>
          ))}
          {file.images.map((e, i) => (
            <Button
              key={e.offset}
              data-id={`ugm-texture-${i}`}
              variant={map === i ? 'primary' : 'secondary'}
              aria-pressed={map === i}
              onClick={() => {
                setMap(i);
              }}
            >
              Texture {e.targetId}
              {e.detailLevel > 0 ? ` · LOD ${e.detailLevel}` : ''}
            </Button>
          ))}
        </div>
      )}
      {map !== null ? (
        <Texture key={map} file={file} index={map} />
      ) : file.meshes.length ? (
        <Scene key={index} file={file} index={index} />
      ) : (
        <div>This UGM has no paired vertex and index chunks.</div>
      )}
    </div>
  );
}
