import React from 'react';
import { Button } from 'ugly-app/client';
import { z } from 'zod';
import { loadPreview, MAX_IMAGE_FILE } from '../native/loadPreview';
import { ImageViewer } from './ImageViewer';
import { imageMime } from '../../../shared/harness/chatFiles';
import { pageRelay } from '../remote/remoteClient';

export const ImageHost = React.createContext<{
  computerId: string;
  sessionId: string;
} | null>(null);
const chunk = z.object({
  data: z.string().min(1),
  size: z.number().int().positive().max(MAX_IMAGE_FILE),
});

async function readImage(
  path: string,
  computerId: string | undefined,
  sessionId: string | undefined,
  signal: AbortSignal,
  preview: boolean,
) {
  if (!computerId || !sessionId) {
    const result = await loadPreview(path, 'image');
    if (result.type !== 'image') throw new Error('Image unavailable');
    return result.url;
  }
  const name = path.split(/[/\\]/).pop();
  let offset = 0;
  let bytes: Uint8Array<ArrayBuffer> | undefined;
  do {
    signal.throwIfAborted();
    const reply = await pageRelay().call(
      computerId,
      preview ? 'chatPreview' : 'generatedImage',
      { sessionId, payload: preview ? { path, offset } : { name, offset } },
      chunk,
    );
    bytes ??= new Uint8Array(reply.size);
    const data = Uint8Array.from(atob(reply.data), (c) => c.charCodeAt(0));
    if (reply.size !== bytes.length || !data.length)
      throw new Error('Image changed');
    bytes.set(data, offset);
    offset += data.length;
  } while (offset < bytes.length);
  return URL.createObjectURL(
    new Blob([bytes], { type: imageMime(path) ?? 'image/png' }),
  );
}

export function GeneratedImage({
  path,
  preview = false,
}: {
  path: string;
  preview?: boolean;
}) {
  const host = React.useContext(ImageHost);
  const [attempt, retry] = React.useState(host && !preview ? 0 : 1);
  const [url, show] = React.useState('');
  const [failed, fail] = React.useState(false);
  const computerId = host?.computerId;
  const sessionId = host?.sessionId;
  React.useEffect(() => {
    if (!attempt) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    fail(false);
    show('');
    void readImage(path, computerId, sessionId, controller.signal, preview)
      .then((value) => {
        if (controller.signal.aborted) URL.revokeObjectURL(value);
        else {
          objectUrl = value;
          show(value);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) fail(true);
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path, attempt, computerId, sessionId, preview]);
  if (failed || !attempt)
    return (
      <Button
        data-id="load-generated-image"
        variant="ghost"
        onClick={() => {
          retry((n) => n + 1);
        }}
      >
        {failed ? 'Image unavailable · Retry' : 'Load generated image'}
      </Button>
    );
  if (!url)
    return (
      <span role="status">
        {preview ? 'Loading preview…' : 'Loading generated image…'}
      </span>
    );
  if (preview)
    return (
      <div style={{ height: '65dvh' }}>
        <ImageViewer
          src={url}
          alt={path.split('/').pop() ?? 'Preview'}
          id="chat-preview-image"
        />
      </div>
    );
  return (
    <a
      data-id="generated-image"
      href={url}
      download={path.split(/[/\\]/).pop()}
      title="Download generated image"
    >
      <img
        src={url}
        alt="Generated image"
        onError={() => {
          fail(true);
        }}
        style={{
          display: 'block',
          maxWidth: '100%',
          maxHeight: '60vh',
          borderRadius: 10,
        }}
      />
    </a>
  );
}
