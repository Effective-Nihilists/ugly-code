import { InlineVideo } from './MediaPreview';
// Preview body shared by the hover card, the popup and the rail thumbnails:
// text (first lines or whole capped text) or an image from an object URL that is
// revoked when the preview unmounts.
import React from 'react';
import { ImageViewer } from './ImageViewer';
import { Button } from 'ugly-app/client';
import { openInStudioTab } from '../native/openInStudio';
import { type AssetKind } from '../assets/sessionAssets';
import { loadPreview, type Preview } from '../native/loadPreview';
import { isMarkdownPath } from './fileViewMode';
import { Markdown } from './Markdown';
import { MONO, v } from './theme';

export { loadPreview };

export function usePreview(
  path: string,
  kind: AssetKind,
  maxBytes: number,
  thumbnail = false,
): Preview | null {
  const [pv, setPv] = React.useState<Preview | null>(null);
  React.useEffect(() => {
    let alive = true;
    let url: string | null = null;
    setPv(null);
    if (kind === 'video' && thumbnail) {
      setPv({ type: 'none', reason: 'Open to preview video' });
      return;
    }
    void loadPreview(path, kind, maxBytes).then((r) => {
      if (r.type === 'image' || r.type === 'audio' || r.type === 'video')
        url = r.url;
      if (alive) setPv(r);
      else if (url !== null) URL.revokeObjectURL(url);
    });
    return () => {
      alive = false;
      if (url !== null) URL.revokeObjectURL(url);
    };
  }, [path, kind, maxBytes, thumbnail]);
  return pv;
}

function formatSize(n: number): string {
  if (n < 1024) return `${String(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function FilePreview({
  path,
  kind,
  lines,
  maxBytes = 65536,
  maxImageHeight = 360,
}: {
  path: string;
  kind: AssetKind;
  /** Show only the first N lines of text (hover card). */
  lines?: number;
  maxBytes?: number;
  maxImageHeight?: number;
}): React.ReactElement {
  const pv = usePreview(
    path,
    kind,
    lines !== undefined ? 4096 : maxBytes,
    lines !== undefined,
  );
  return (
    <PreviewBody
      path={path}
      pv={pv}
      {...(lines !== undefined ? { lines } : {})}
      maxImageHeight={maxImageHeight}
    />
  );
}

/** What a loaded preview looks like; null while it loads. */
export function PreviewBody({
  path,
  pv,
  lines,
  maxImageHeight = 360,
}: {
  path: string;
  pv: Preview | null;
  lines?: number;
  maxImageHeight?: number;
}): React.ReactElement {
  if (pv === null)
    return (
      <div
        data-id="file-preview-loading"
        style={{ color: v('muted'), fontSize: 13 }}
      >
        Loading...
      </div>
    );
  if (pv.type === 'none') {
    return (
      <div
        data-id="file-preview-none"
        style={{ color: v('muted'), fontSize: 13 }}
      >
        No preview ({pv.reason})
      </div>
    );
  }
  if (pv.type === 'model3d') {
    return (
      <div
        data-id="file-preview-model3d"
        style={{ display: 'flex', alignItems: 'center', gap: 10 }}
      >
        <span style={{ color: v('muted'), fontSize: 13 }}>
          3D model, {formatSize(pv.size)}
        </span>
        <Button
          data-id="file-preview-model3d-open"
          aria-label="Open the 3D model in Studio"
          variant="secondary"
          onClick={() => {
            void openInStudioTab(path);
          }}
        >
          Open in Studio
        </Button>
      </div>
    );
  }
  if (pv.type === 'video')
    return <InlineVideo src={pv.url} alt={path.split('/').pop() ?? 'Video'} />;
  if (pv.type === 'audio') {
    return (
      <audio
        data-id="file-preview-audio"
        aria-label="Audio preview"
        controls
        src={pv.url}
        style={{ display: 'block', width: '100%' }}
      />
    );
  }
  if (pv.type === 'image') {
    if (lines === undefined)
      return (
        <div style={{ height: 'min(63dvh, 820px)' }}>
          <ImageViewer
            key={pv.url}
            id="file-preview-image"
            src={pv.url}
            alt={path.split('/').pop() ?? path}
          />
        </div>
      );
    return (
      <img
        data-id="file-preview-image"
        alt=""
        src={pv.url}
        style={{
          display: 'block',
          maxWidth: '100%',
          maxHeight: maxImageHeight,
          borderRadius: 8,
          objectFit: 'contain',
        }}
      />
    );
  }
  if (isMarkdownPath(path)) {
    // The whole capped text: the card clips it, and a cut fence or list is repaired.
    return (
      <div data-id="file-preview-markdown">
        <Markdown
          text={pv.text}
          cwd={path.slice(0, path.lastIndexOf('/'))}
          base={path.slice(0, path.lastIndexOf('/'))}
          linkify={false}
          streaming={pv.truncated}
          compact={lines !== undefined}
        />
      </div>
    );
  }
  const shown =
    lines !== undefined
      ? pv.text.split('\n').slice(0, lines).join('\n')
      : pv.text;
  const cut =
    pv.truncated || (lines !== undefined && pv.text.split('\n').length > lines);
  return (
    <div>
      <pre
        data-id="file-preview-text"
        style={{
          margin: 0,
          fontFamily: MONO,
          fontSize: 12,
          lineHeight: 1.5,
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
        }}
      >
        {shown}
      </pre>
      {cut && (
        <div
          data-id="file-preview-truncated"
          style={{ color: v('muted'), fontSize: 12, marginTop: 6 }}
        >
          {pv.truncated ? 'Truncated' : '...'}
        </div>
      )}
    </div>
  );
}
