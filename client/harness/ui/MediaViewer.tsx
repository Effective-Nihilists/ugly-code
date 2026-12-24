import { InlineVideo } from './MediaPreview';
// An image, video or audio file in the Code tab. Bytes come through the native fs into an
// object URL (revoked when the file changes or the view goes away). An image follows the
// file while it shows. Over the cap, or on the phone, it says so and offers the nearest
// alternative.
import React from 'react';
import { ImageViewer } from './ImageViewer';
import { Button } from 'ugly-app/client';
import { native } from 'ugly-app/native';
import { openInStudioTab } from '../native/openInStudio';
import { MEDIA_CAP_BYTES, type MediaKind } from '../native/mediaKind';
import { useOpenFilePopup } from './FileLink';
import { v } from './theme';

const UgmViewer = React.lazy(() => import('./UgmViewer'));

type State =
  | { kind: 'loading' }
  | { kind: 'ready'; url: string }
  | { kind: 'big'; mb: number }
  | { kind: 'failed' };

export function MediaViewer({
  path,
  kind,
  mime,
  local,
  cwd,
  active,
}: {
  path: string;
  kind: MediaKind;
  mime: string;
  local: boolean;
  cwd: string;
  /** False while the Code tab is hidden: no polling. */
  active: boolean;
}): React.ReactElement {
  const popupFor = useOpenFilePopup(cwd);
  const [state, setState] = React.useState<State>({ kind: 'loading' });
  /** The mtime on screen (null: nothing read yet); a newer one loads the file again. */
  const shown = React.useRef<number | null>(null);
  /** The last read found no file: load as soon as there is one. */
  const missing = React.useRef(false);
  const [version, setVersion] = React.useState(0);
  React.useEffect(() => {
    shown.current = null;
    setState({ kind: 'loading' });
  }, [path, kind, mime, local]);
  React.useEffect(() => {
    if (!local) return;
    const live: { alive: boolean; url: string | null } = {
      alive: true,
      url: null,
    };
    const isLive = (): boolean => live.alive;
    missing.current = false;
    void (async () => {
      try {
        const st = await native.fs.stat(path).catch((e: unknown) => {
          if (isLive()) missing.current = true;
          throw e;
        });
        if (!isLive()) return;
        shown.current = st.mtimeMs;
        const cap = MEDIA_CAP_BYTES[kind];
        if (st.size > cap) {
          setState({ kind: 'big', mb: Math.round(cap / (1024 * 1024)) });
          return;
        }
        const data = await native.fs.readFileBytes(path);
        if (!isLive()) return;
        const url = URL.createObjectURL(
          new Blob([data.slice().buffer], { type: mime }),
        );
        live.url = url;
        setState({ kind: 'ready', url });
      } catch (e) {
        console.error('Could not read the media file', path, e);
        if (isLive()) setState({ kind: 'failed' });
      }
    })();
    return () => {
      live.alive = false;
      if (live.url !== null) URL.revokeObjectURL(live.url);
    };
  }, [path, kind, mime, local, version]);

  // The agent may draw the image again while it is open. Not for sound and video:
  // loading them again would stop what plays.
  React.useEffect(() => {
    if (!local || !active || kind !== 'image') return;
    let alive = true;
    const check = (): void => {
      native.fs.stat(path).then(
        (st) => {
          if (!alive) return;
          const newer = shown.current !== null && st.mtimeMs !== shown.current;
          if (missing.current || newer) setVersion((n) => n + 1);
        },
        () => {
          // Not there, or being replaced: keep what shows and look again.
        },
      );
    };
    check();
    const id = setInterval(check, 2000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [path, kind, local, active]);

  const note = (
    id: string,
    text: string,
    studio: boolean,
  ): React.ReactElement => (
    <div
      data-id={id}
      style={{
        padding: 24,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        alignItems: 'flex-start',
        color: v('muted'),
        fontSize: 14,
      }}
    >
      <div>{text}</div>
      {studio && (
        <Button
          data-id="code-media-open-in-studio"
          variant="secondary"
          onClick={() => {
            void openInStudioTab(path).then((r) => {
              if (r === 'unsupported') popupFor(path);
            });
          }}
        >
          Open in Studio
        </Button>
      )}
    </div>
  );

  if (!local)
    return note('code-media-remote', 'Open this file on your computer.', false);
  if (state.kind === 'loading')
    return note('code-media-loading', 'Loading...', false);
  if (state.kind === 'big')
    return note('code-media-big', `It is over ${state.mb} MB.`, true);
  if (state.kind === 'failed')
    return note('code-media-failed', 'It could not be read.', true);

  return (
    <div
      data-id="code-media"
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        overflow: 'auto',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        boxSizing: 'border-box',
      }}
    >
      {kind === 'ugm' && (
        <React.Suspense fallback="Loading model…">
          <UgmViewer key={state.url} url={state.url} />
        </React.Suspense>
      )}
      {kind === 'image' && (
        <ImageViewer
          key={path}
          id="code-media-image"
          src={state.url}
          alt={path.slice(path.lastIndexOf('/') + 1)}
        />
      )}
      {kind === 'video' && (
        <InlineVideo
          id="code-media-video"
          src={state.url}
          alt={path.split('/').pop() ?? 'Video'}
        />
      )}
      {kind === 'audio' && (
        <audio
          data-id="code-media-audio"
          controls
          src={state.url}
          style={{ width: '100%', maxWidth: 480 }}
        />
      )}
    </div>
  );
}
