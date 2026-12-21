// An image, video or audio file in the Code tab. Bytes come through the native fs into an
// object URL (revoked when the file changes or the view goes away). Over the cap, or on
// the phone, it says so and offers the nearest alternative.
import React from 'react';
import { Button } from 'ugly-app/client';
import { native } from 'ugly-app/native';
import { openInStudioTab } from '../native/openInStudio';
import { MEDIA_CAP_BYTES, type MediaKind } from '../native/mediaKind';
import { useOpenFilePopup } from './FileLink';
import { v } from './theme';

type State =
  | { kind: 'loading' }
  | { kind: 'ready'; url: string }
  | { kind: 'big'; mb: number }
  | { kind: 'failed' };

const CHECKER =
  'repeating-conic-gradient(#8884 0% 25%, transparent 0% 50%) 50% / 16px 16px';

export function MediaViewer({
  path,
  kind,
  mime,
  local,
  cwd,
}: {
  path: string;
  kind: MediaKind;
  mime: string;
  local: boolean;
  cwd: string;
}): React.ReactElement {
  const popupFor = useOpenFilePopup(cwd);
  const [state, setState] = React.useState<State>({ kind: 'loading' });
  React.useEffect(() => {
    if (!local) return;
    const live: { alive: boolean; url: string | null } = {
      alive: true,
      url: null,
    };
    const isLive = (): boolean => live.alive;
    setState({ kind: 'loading' });
    void (async () => {
      try {
        const st = await native.fs.stat(path);
        if (!isLive()) return;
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
      } catch {
        if (isLive()) setState({ kind: 'failed' });
      }
    })();
    return () => {
      live.alive = false;
      if (live.url !== null) URL.revokeObjectURL(live.url);
    };
  }, [path, kind, mime, local]);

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
      {kind === 'image' && (
        <img
          data-id="code-media-image"
          alt={path.slice(path.lastIndexOf('/') + 1)}
          src={state.url}
          style={{
            maxWidth: '100%',
            maxHeight: '100%',
            objectFit: 'contain',
            background: CHECKER,
          }}
        />
      )}
      {kind === 'video' && (
        <video
          data-id="code-media-video"
          controls
          src={state.url}
          style={{ maxWidth: '100%', maxHeight: '100%' }}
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
