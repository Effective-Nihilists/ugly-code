// Renders an HTML file in a sandboxed iframe (scripts on, no same-origin, so the page
// can never reach this app). Relative assets in the file's folder are inlined first,
// so `./support.js` and `img/logo.png` work; the rest load as the page asks.
import React from 'react';
import { native } from 'ugly-app/native';
import { inlineHtmlAssets } from './htmlInline';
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
}: {
  path: string;
  html: string;
  read?: typeof readAsset;
}): React.ReactElement {
  const [doc, setDoc] = React.useState<string | null>(null);
  React.useEffect(() => {
    let alive = true;
    // Typing in Source re-renders the preview; wait for a pause first.
    const t = setTimeout(() => {
      void inlineHtmlAssets(html, path, read).then((d) => {
        if (alive) setDoc(d);
      });
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [html, path, read]);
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
    <iframe
      data-id="html-preview"
      title={`Preview of ${path.slice(path.lastIndexOf('/') + 1)}`}
      sandbox="allow-scripts"
      srcDoc={doc}
      style={{
        flex: 1,
        width: '100%',
        minHeight: 0,
        border: 0,
        borderRadius: 8,
        background: '#FFFFFF',
      }}
    />
  );
}
