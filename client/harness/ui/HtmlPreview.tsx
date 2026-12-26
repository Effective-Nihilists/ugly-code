// Renders an HTML file in a sandboxed iframe (scripts on, no same-origin, so the page
// can never reach this app). Relative assets in the file's folder are inlined first,
// so `./support.js` and `img/logo.png` work; the rest load as the page asks.
import React from 'react';
import { native } from 'ugly-app/native';
import { htmlDocument } from './htmlDocument';
import { v } from './theme';

const MAX_ASSET_BYTES = 2 * 1024 * 1024;

async function readAsset(abs: string): Promise<Uint8Array | null> {
  try {
    const st = await native.fs.stat(abs);
    if (!st.isFile || st.size > MAX_ASSET_BYTES) return null;
    return await native.fs.readFileBytes(abs);
  } catch {
    return null;
  }
}

export function HtmlPreview({
  path,
  html,
  read = readAsset,
  hash = '',
  onScrollY,
  onNavigate,
}: {
  path: string;
  html: string;
  read?: typeof readAsset;
  hash?: string;
  onScrollY?: (y: number) => void;
  onNavigate?: (path: string, hash: string) => void;
}): React.ReactElement {
  const [doc, setDoc] = React.useState<Awaited<
    ReturnType<typeof htmlDocument>
  > | null>(null);
  const frame = React.useRef<HTMLIFrameElement>(null);
  const [error, setError] = React.useState('');
  React.useEffect(() => {
    let request = 0;
    const follow = async (e: MessageEvent<unknown>) => {
      if (
        !e.source ||
        e.source !== frame.current?.contentWindow ||
        !e.data ||
        typeof e.data !== 'object' ||
        !('previewLink' in e.data) ||
        typeof e.data.previewLink !== 'string'
      )
        return;
      // Only accept links already present in the displayed file, never a path from the frame.
      const target = doc?.links.get(e.data.previewLink);
      if (!target) return;
      const current = ++request;
      const bytes = await read(target.path).catch(() => null);
      if (!bytes) {
        if (current === request) setError('Could not open ' + target.path);
        return;
      }
      const next = await htmlDocument(
        target,
        new TextDecoder().decode(bytes),
        read,
      );
      if (current === request) {
        setError('');
        setDoc(next);
        onNavigate?.(target.path, target.hash);
      }
    };
    const listener = (e: MessageEvent<unknown>) => {
      if (
        e.source &&
        e.source === frame.current?.contentWindow &&
        e.data &&
        typeof e.data === 'object' &&
        'previewScroll' in e.data &&
        typeof e.data.previewScroll === 'number' &&
        Number.isFinite(e.data.previewScroll)
      )
        onScrollY?.(e.data.previewScroll);
      void follow(e);
    };
    window.addEventListener('message', listener);
    return () => {
      request++;
      window.removeEventListener('message', listener);
    };
  }, [doc, read, path, html, hash, onScrollY, onNavigate]);
  React.useEffect(() => {
    let alive = true;
    // Typing in Source re-renders the preview; wait for a pause first.
    const t = setTimeout(() => {
      void htmlDocument({ path, hash }, html, read).then((d) => {
        if (alive) setDoc(d);
      });
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [html, path, read, hash]);
  if (doc === null) {
    return (
      <div
        data-id="html-preview-loading"
        style={{ padding: 16, color: v('muted'), fontSize: 13 }}
      >
        Rendering...
      </div>
    );
  }
  return (
    <>
      {error && <div role="alert">{error}</div>}
      <iframe
        ref={frame}
        data-id="html-preview"
        title={`Preview of ${path.slice(path.lastIndexOf('/') + 1)}`}
        sandbox="allow-scripts"
        srcDoc={doc.html}
        style={{
          flex: 1,
          width: '100%',
          minHeight: 0,
          border: 0,
          borderRadius: 8,
          background: '#FFFFFF',
        }}
      />
    </>
  );
}
