import React from 'react';
import { Button } from 'ugly-app/client';
import { z } from 'zod';
import { native, nativePlatform } from 'ugly-app/native';
import {
  decodeBytes,
  PreviewGrant,
  previewOrigin,
} from '../../../shared/harness/preview';
import { ActivitySpinner } from '../../ActivitySpinner';
import { GlassTabs } from '../ui/GlassTabs';
import { v } from '../ui/theme';
import { pageRelay } from './remoteClient';
import { previewBytes } from './previewBytes';

export const previewStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 35,
  display: 'flex',
  flexDirection: 'column',
  color: v('text'),
  background: v('bg'),
  paddingTop: 'var(--safe-area-inset-top)',
  paddingBottom: 'var(--safe-area-inset-bottom)',
  boxSizing: 'border-box',
};
interface Props {
  computerId: string;
  computerName: string;
  sessionId: string;
  close: () => void;
  ask: (text: string, image?: File) => void;
}
function Bar({
  title,
  name,
  close,
  ask,
}: {
  title: string;
  name: string;
  close: () => void;
  ask: () => void;
}) {
  const [copied, setCopied] = React.useState('');
  return (
    <div
      style={{
        display: 'flex',
        gap: 6,
        alignItems: 'center',
        padding: '6px 10px',
        borderBottom: '1px solid ' + v('line'),
      }}
    >
      <Button
        variant="ghost"
        data-id="preview-close"
        aria-label="Close preview"
        onClick={close}
        style={{ minHeight: 44 }}
      >
        ‹ Chat
      </Button>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 12, color: v('muted') }}>{name}</div>
        <div
          title={title}
          style={{
            whiteSpace: 'nowrap',
            textOverflow: 'ellipsis',
            overflow: 'hidden',
            fontSize: 13,
            userSelect: 'text',
          }}
        >
          {title}
        </div>
      </div>
      <Button
        variant="ghost"
        data-id="preview-copy"
        aria-label="Copy original link"
        onClick={() => {
          void navigator.clipboard.writeText(title).then(
            () => {
              setCopied('Copied');
            },
            () => {
              setCopied('Unavailable');
            },
          );
        }}
      >
        {copied || 'Copy'}
      </Button>
      <Button data-id="preview-ask" variant="secondary" onClick={ask}>
        Ask agent
      </Button>
    </div>
  );
}

function WebFrame({ grant, url }: { grant: PreviewGrant; url: URL }) {
  const [width, setWidth] = React.useState<'phone' | 'tablet' | 'desktop'>(
    'phone',
  );
  const [loaded, setLoaded] = React.useState(false);
  const [timeout, setTimeoutNote] = React.useState(false);
  const box = React.useRef<HTMLDivElement>(null);
  const frame = React.useRef<HTMLIFrameElement>(null);
  const started = React.useRef(false);
  const [size, setSize] = React.useState(0);
  React.useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => {
      setSize(el.clientWidth);
    };
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, []);
  React.useEffect(() => {
    if (started.current) return;
    started.current = true;
    const form = document.createElement('form');
    form.method = 'POST';
    form.target = grant.id;
    form.action = previewOrigin(grant.id) + '/_preview-start';
    for (const [name, value] of Object.entries({
      ticket: grant.ticket,
      path: url.pathname + url.search + url.hash,
    })) {
      const input = document.createElement('input');
      input.type = 'hidden';
      input.name = name;
      input.value = value;
      form.append(input);
    }
    document.body.append(form);
    try {
      form.submit();
    } finally {
      form.remove();
    }
  }, [grant, url]);
  React.useEffect(() => {
    if (loaded) return;
    const timer = setTimeout(() => {
      setTimeoutNote(true);
    }, 15000);
    return () => {
      clearTimeout(timer);
    };
  }, [loaded]);
  const w = width === 'desktop' ? 1280 : width === 'tablet' ? 820 : size;
  const scale = size && w ? Math.min(1, size / w) : 1;
  return (
    <>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '6px 10px',
        }}
      >
        <div style={{ flex: 1 }}>
          <GlassTabs
            selected={width}
            onSelect={setWidth}
            tabs={[
              { key: 'phone', label: 'Phone' },
              { key: 'tablet', label: 'Tablet' },
              { key: 'desktop', label: 'Desktop' },
            ]}
            idPrefix="preview-width-"
            ariaLabel="Preview size"
            showTrack
            height={36}
          />
        </div>
        <Button
          data-id="preview-reload"
          variant="ghost"
          aria-label="Reload original page"
          onClick={() => {
            if (frame.current) {
              setLoaded(false);
              setTimeoutNote(false);
              frame.current.src =
                previewOrigin(grant.id) + url.pathname + url.search + url.hash;
            }
          }}
        >
          ↻
        </Button>
      </div>
      <div
        ref={box}
        style={{
          flex: 1,
          minHeight: 0,
          overflow: 'hidden',
          position: 'relative',
        }}
      >
        {!loaded && (
          <div role="status" style={{ position: 'absolute', inset: 20 }}>
            {timeout ? (
              'Preview did not load. Reopen this link to reconnect.'
            ) : (
              <ActivitySpinner />
            )}
          </div>
        )}
        <iframe
          data-id="website-preview"
          ref={frame}
          title={'Website on ' + url.host}
          name={grant.id}
          sandbox="allow-scripts allow-same-origin allow-forms"
          referrerPolicy="no-referrer"
          onLoad={() => {
            if (started.current) setLoaded(true);
          }}
          style={{
            position: 'absolute',
            border: 0,
            top: 0,
            left: Math.max(0, (size - w * scale) / 2),
            width: w || '100%',
            height: String(100 / scale) + '%',
            transformOrigin: 'top left',
            transform: 'scale(' + String(scale) + ')',
            background: 'white',
            opacity: loaded ? 1 : 0,
          }}
        />
      </div>
    </>
  );
}

export function PhoneWebsite({
  computerId,
  sessionId,
  computerName,
  url,
  close,
  ask,
}: Props & { url: URL }) {
  const [notice, setNotice] = React.useState('');
  const picker = React.useRef<HTMLInputElement>(null);
  const attach = (file: File) => {
    ask('Please review this screenshot of ' + url.href + '.', file);
  };
  const capture = async () => {
    if (!['ios', 'android'].includes(nativePlatform())) {
      picker.current?.click();
      return;
    }
    try {
      const data = decodeBytes(
        (await native.capture.screenshot()).replace(
          /^data:image\/\w+;base64,/,
          '',
        ),
      );
      if (!data.length) throw new Error();
      const jpeg = data[0] === 255;
      attach(
        new File([new Uint8Array(data)], jpeg ? 'preview.jpg' : 'preview.png', {
          type: jpeg ? 'image/jpeg' : 'image/png',
        }),
      );
    } catch {
      setNotice('Capture unavailable. Choose a screenshot instead.');
      picker.current?.click();
    }
  };
  const [attempt, start] = React.useState(0);
  const [grant, setGrant] = React.useState<PreviewGrant>();
  const [error, fail] = React.useState('');
  React.useEffect(() => {
    if (!attempt) return;
    let closed = false;
    let active: string | undefined;
    const stop = (id: string) => {
      void pageRelay()
        .call(
          computerId,
          'previewSite',
          { sessionId, payload: { action: 'stop', id } },
          z.unknown(),
        )
        .catch(() => undefined);
    };
    fail('');
    void pageRelay()
      .call(
        computerId,
        'previewSite',
        {
          sessionId,
          timeoutMs: 22000,
          payload: {
            action: 'start',
            url: url.href,
            approvedOrigin: url.origin,
          },
        },
        PreviewGrant,
      )
      .then((result) => {
        if (closed) stop(result.id);
        else {
          active = result.id;
          setGrant(result);
        }
      })
      .catch((e: unknown) => {
        if (!closed)
          fail(e instanceof Error ? e.message : 'Cannot open website.');
      });
    return () => {
      closed = true;
      if (active) stop(active);
    };
  }, [computerId, sessionId, url, attempt]);
  return (
    <div
      role="dialog"
      aria-label="Website preview"
      data-id="phone-website"
      style={previewStyle}
    >
      <Bar
        title={url.href}
        name={computerName}
        close={close}
        ask={() => {
          ask('Please review ' + url.href + '.');
        }}
      />
      {grant ? (
        <>
          <WebFrame url={url} grant={grant} />
          {notice && (
            <div role="status" style={{ textAlign: 'center', fontSize: 12 }}>
              {notice}
            </div>
          )}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-evenly',
              padding: 4,
            }}
          >
            <Button
              data-id="preview-desktop"
              variant="ghost"
              onClick={() => {
                void pageRelay()
                  .call(
                    computerId,
                    'previewSite',
                    { sessionId, payload: { action: 'desktop', id: grant.id } },
                    z.object({ ok: z.literal(true) }),
                  )
                  .then(
                    () => {
                      setNotice('Opened on ' + computerName);
                    },
                    () => {
                      setNotice('Could not open on ' + computerName);
                    },
                  );
              }}
            >
              Open on computer
            </Button>
            <input
              ref={picker}
              hidden
              type="file"
              accept="image/*"
              aria-label="Choose screenshot"
              data-id="preview-picker"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) attach(file);
              }}
            />
            <Button
              data-id="preview-capture"
              variant="ghost"
              onClick={() => {
                void capture();
              }}
            >
              Attach screenshot
            </Button>
          </div>
        </>
      ) : (
        <div
          style={{
            padding: 24,
            margin: 'auto',
            maxWidth: 410,
            overflowWrap: 'anywhere',
          }}
        >
          <h3>Preview on {computerName}?</h3>
          <p style={{ userSelect: 'text' }}>{url.href}</p>
          <p style={{ fontSize: 14, color: v('muted') }}>
            This page can interact with {url.origin} on your computer until you
            close the preview. Only open a service you trust.
          </p>
          {error && <p role="alert">{error}</p>}
          {attempt && !error ? (
            <ActivitySpinner />
          ) : (
            <Button
              data-id="preview-approve"
              onClick={() => {
                start((n) => n + 1);
              }}
            >
              {error ? 'Retry' : 'Open preview'}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export function PhoneBinary({
  computerId,
  sessionId,
  computerName,
  path,
  close,
  ask,
}: Props & { path: string }) {
  const [url, setUrl] = React.useState('');
  const [error, fail] = React.useState('');
  const name = path.split('/').pop() ?? 'File';
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const mime: Record<string, string> = {
    pdf: 'application/pdf',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mov: 'video/quicktime',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    svg: 'image/svg+xml',
    avif: 'image/avif',
  };
  const type = mime[ext] ?? 'application/octet-stream';
  React.useEffect(() => {
    const ctrl = new AbortController();
    let made = '';
    void previewBytes(computerId, sessionId, path, ctrl.signal)
      .then(({ bytes }) => {
        if (ctrl.signal.aborted) return;
        made = URL.createObjectURL(new Blob([bytes], { type }));
        setUrl(made);
      })
      .catch((e: unknown) => {
        if (!ctrl.signal.aborted)
          fail(e instanceof Error ? e.message : 'File unavailable.');
      });
    return () => {
      ctrl.abort();
      if (made) URL.revokeObjectURL(made);
    };
  }, [path, computerId, sessionId, type]);
  return (
    <div
      role="dialog"
      aria-label="File preview"
      data-id="phone-binary"
      style={previewStyle}
    >
      <Bar
        title={path}
        name={computerName}
        close={close}
        ask={() => {
          ask('About ' + path + ', ');
        }}
      />
      {error ? (
        <div role="alert">{error}</div>
      ) : !url ? (
        <ActivitySpinner />
      ) : (
        <>
          <a
            data-id="preview-download"
            download={name}
            href={url}
            style={{ padding: 12, color: v('accent') }}
          >
            Download {name}
          </a>
          {type === 'application/pdf' ? (
            <iframe
              title={name}
              data-id="preview-pdf"
              src={url}
              style={{ border: 0, flex: 1 }}
            />
          ) : type.startsWith('image/') ? (
            <img
              alt={name}
              src={url}
              style={{ objectFit: 'contain', minHeight: 0, flex: 1 }}
            />
          ) : type.startsWith('video/') || type.startsWith('audio/') ? (
            <video
              controls
              playsInline
              src={url}
              style={{ minHeight: 0, flex: 1 }}
            />
          ) : null}
        </>
      )}
    </div>
  );
}
