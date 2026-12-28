import { withLaunchDiagnostics } from './previewDiagnostics';
import {
  PREVIEW_SUFFIX,
  previewResponseHeaders,
  PREVIEW_IDLE,
  PREVIEW_LIFETIME,
  HostGrant,
  FromDesktop,
  decodeBytes,
  encodeBytes,
  FromBrowser,
} from '../shared/harness/preview';

type Socket = WebSocket & { accept(): void };
declare const WebSocketPair: new () => { 0: Socket; 1: Socket };
interface Binding {
  getByName(id: string): { fetch(request: Request): Promise<Response> };
}
function binding(env: unknown) {
  const b = (env as { PREVIEW?: Binding } | undefined)?.PREVIEW;
  if (!b) throw new Error('Preview gateway unavailable.');
  return b;
}

export async function registerPreview(env: unknown) {
  const id = crypto.randomUUID();
  const res = await binding(env)
    .getByName(id)
    .fetch(new Request('https://internal/create', { method: 'POST' }));
  if (!res.ok) throw new Error('Could not reserve a preview.');
  return HostGrant.parse({ id, ...((await res.json()) as object) });
}

const denied = () =>
  new Response('This preview has expired. Open the link again from chat.', {
    status: 403,
    headers: { 'cache-control': 'no-store' },
  });
export function previewRoute(
  request: Request,
  env: unknown,
): Promise<Response> | Response | null {
  const url = new URL(request.url);
  const prefix = '/_desktop-preview/';
  const host =
    url.hostname === 'code.ugly.bot' && url.pathname.startsWith(prefix);
  // Never serve the main app on a retired or malformed preview hostname.
  if (url.hostname.endsWith('.preview.ugly.bot')) return denied();
  if (!host && !url.hostname.endsWith(PREVIEW_SUFFIX)) return null;
  const id = host
    ? url.pathname.slice(prefix.length)
    : url.hostname.slice(0, -PREVIEW_SUFFIX.length);
  if (
    !HostGrant.shape.id.safeParse(id).success ||
    url.protocol !== 'https:' ||
    url.port
  )
    return denied();
  return binding(env).getByName(id).fetch(request);
}
function upgrade(socket: Socket, protocol = '') {
  return new Response(null, {
    status: 101,
    webSocket: socket,
    headers: protocol ? { 'Sec-WebSocket-Protocol': protocol } : {},
  } as ResponseInit);
}
interface Pending {
  resolve: (r: Response) => void;
  timer: ReturnType<typeof setTimeout>;
  stream?: ReadableStreamDefaultController<Uint8Array>;
  ws?: Socket;
  head: boolean;
  iframe: boolean;
  hostname: string;
}
const COOKIE = '__Host-uc-preview';
const CODE = 'https://code.ugly.bot';

// One origin and one in-memory capability per preview. No persisted tickets,
// no shared browser profile, no fallthrough to the application on this host.
export class PreviewDO {
  private hostKey = '';
  private ticket = '';
  private cookie = '';
  private host?: Socket;
  private seq = 0;
  private requests = new Map<number, Pending>();
  private idle?: ReturnType<typeof setTimeout>;
  private lifetime?: ReturnType<typeof setTimeout>;
  private touch(ms = PREVIEW_IDLE) {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      this.stop();
    }, ms);
  }
  private stop() {
    clearTimeout(this.idle);
    clearTimeout(this.lifetime);
    this.ticket = this.cookie = this.hostKey = '';
    const socket = this.host;
    this.host = undefined;
    for (const seq of this.requests.keys()) this.finish(seq, true);
    socket?.close();
  }
  private send(f: FromBrowser) {
    if (this.host?.readyState === 1) this.host.send(JSON.stringify(f));
  }
  private finish(seq: number, failed = false) {
    const p = this.requests.get(seq);
    if (!p) return;
    this.requests.delete(seq);
    clearTimeout(p.timer);
    if (p.ws) p.ws.close();
    else if (p.stream) {
      if (failed) p.stream.error(new Error('Preview disconnected'));
      else p.stream.close();
    } else
      p.resolve(
        new Response(
          'The development server did not respond. Check that it is running and retry.',
          { status: 502 },
        ),
      );
  }
  private answer(raw: unknown) {
    if (typeof raw !== 'string') {
      this.stop();
      return;
    }
    const msg = FromDesktop.parse(JSON.parse(raw));
    const p = this.requests.get(msg.seq);
    if (!p) return;
    this.touch();
    switch (msg.kind) {
      case 'failure': {
        this.finish(msg.seq, true);
        return;
      }
      case 'end': {
        this.finish(msg.seq);
        return;
      }
      case 'response': {
        const headers = new Headers();
        for (const key of [...previewResponseHeaders, 'location'])
          if (msg.headers[key]) headers.set(key, msg.headers[key]);
        headers.set('Cache-Control', 'no-store');
        headers.set('Referrer-Policy', 'no-referrer');
        headers.set(
          'Content-Security-Policy',
          'frame-ancestors ' +
            CODE +
            "; worker-src 'none'; base-uri 'self'; form-action 'self'; connect-src 'self' wss://" +
            p.hostname,
        );
        headers.set('X-Content-Type-Options', 'nosniff');
        headers.set(
          'Permissions-Policy',
          'camera=(), microphone=(), geolocation=()',
        );
        const empty = p.head || [204, 205, 304].includes(msg.status);
        const body = empty
          ? null
          : new ReadableStream<Uint8Array>({
              start(c) {
                p.stream = c;
              },
              cancel: () => {
                clearTimeout(p.timer);
                this.requests.delete(msg.seq);
                this.send({ kind: 'end', seq: msg.seq });
              },
            });
        const response = new Response(body, { status: msg.status, headers });
        p.resolve(p.iframe ? withLaunchDiagnostics(response) : response);
        if (empty) this.finish(msg.seq);
        break;
      }
      case 'chunk':
        p.stream?.enqueue(decodeBytes(msg.data));
        break;
      case 'upgraded': {
        clearTimeout(p.timer);
        const pair = new WebSocketPair();
        const ws = pair[1];
        p.ws = ws;
        ws.accept();
        ws.addEventListener('message', (e) => {
          this.touch();
          const value: unknown = e.data;
          const data =
            typeof value === 'string'
              ? value
              : encodeBytes(new Uint8Array(value as ArrayBuffer));
          if (data.length > 384 * 1024) {
            ws.close(1009);
            return;
          }
          this.send({
            kind: 'message',
            seq: msg.seq,
            data,
            binary: typeof value !== 'string',
          });
        });
        ws.addEventListener('close', () => {
          this.requests.delete(msg.seq);
          this.send({ kind: 'end', seq: msg.seq });
        });
        p.resolve(upgrade(pair[0], msg.protocol));
        break;
      }
      case 'message':
        p.ws?.send(msg.binary ? decodeBytes(msg.data) : msg.data);
        break;
    }
  }
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (
      url.href === 'https://internal/create' &&
      req.method === 'POST' &&
      !this.hostKey &&
      !this.host
    ) {
      this.hostKey = crypto.randomUUID();
      this.ticket = crypto.randomUUID();
      this.touch(30000);
      this.lifetime = setTimeout(() => {
        this.stop();
      }, PREVIEW_LIFETIME);
      return Response.json({ hostKey: this.hostKey, ticket: this.ticket });
    }
    const ws = req.headers.get('upgrade')?.toLowerCase() === 'websocket';
    if (url.origin === CODE) {
      if (
        !ws ||
        !this.hostKey ||
        req.headers.get('authorization') !== 'Bearer ' + this.hostKey
      )
        return denied();
      this.hostKey = '';
      const pair = new WebSocketPair();
      this.host = pair[1];
      this.host.accept();
      this.host.addEventListener('message', (e) => {
        try {
          this.answer(e.data);
        } catch {
          this.stop();
        }
      });
      this.host.addEventListener('close', () => {
        this.stop();
      });
      this.host.addEventListener('error', () => {
        this.stop();
      });
      return upgrade(pair[0]);
    }
    if (this.host?.readyState !== 1) return denied();
    const origin = req.headers.get('origin');
    if (
      url.pathname === '/_preview-start' &&
      req.method === 'POST' &&
      origin === CODE &&
      this.ticket
    ) {
      const form = await req.formData();
      const path = form.get('path');
      if (
        !this.ticket ||
        form.get('ticket') !== this.ticket ||
        typeof path !== 'string' ||
        !path.startsWith('/') ||
        new URL(path, url).origin !== url.origin
      )
        return denied();
      this.ticket = '';
      this.cookie = crypto.randomUUID();
      this.touch();
      return new Response(null, {
        status: 303,
        headers: {
          'Location': new URL(path, url).href,
          'Cache-Control': 'no-store',
          'Set-Cookie':
            COOKIE +
            '=' +
            this.cookie +
            '; Path=/; HttpOnly; Secure; SameSite=Strict',
        },
      });
    }
    if (
      !this.cookie ||
      !(req.headers.get('cookie') ?? '')
        .split(/;\s*/)
        .includes(COOKIE + '=' + this.cookie)
    )
      return denied();
    if ((ws || !['GET', 'HEAD'].includes(req.method)) && origin !== url.origin)
      return denied();
    if (origin && origin !== url.origin && origin !== CODE) return denied();
    if (this.requests.size >= 64) return new Response('Busy', { status: 429 });
    const headers: Record<string, string> = {};
    for (const name of [
      'accept',
      'accept-language',
      'content-type',
      'range',
      'if-none-match',
    ]) {
      const value = req.headers.get(name);
      if (value) headers[name] = value;
    }
    // Preserve the browser's fetch metadata only within this preview.
    // The bootstrap form itself is posted from Code, a different origin.
    if (
      req.headers.get('sec-fetch-site') === 'same-origin' &&
      (!origin || origin === url.origin)
    )
      headers['sec-fetch-site'] = 'same-origin';
    const seq = ++this.seq,
      path = url.pathname + url.search;
    let body: string | undefined;
    if (req.body) {
      // A forwarded Worker request may be chunked even for a small JSON
      // payload. Bound the stream itself instead of requiring Content-Length.
      const limit = 256 * 1024;
      if (Number(req.headers.get('content-length')) > limit)
        return new Response('Upload too large', { status: 413 });
      const reader = req.body.getReader();
      const bytes = new Uint8Array(limit);
      let length = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          if (length + chunk.value.byteLength > limit) {
            await reader.cancel();
            return new Response('Upload too large', { status: 413 });
          }
          bytes.set(chunk.value, length);
          length += chunk.value.byteLength;
        }
      } finally {
        reader.releaseLock();
      }
      body = encodeBytes(bytes.subarray(0, length));
    }
    const frame = FromBrowser.safeParse(
      ws
        ? {
            kind: 'upgrade',
            seq,
            path,
            headers,
            protocols: (req.headers.get('sec-websocket-protocol') ?? '')
              .split(/,\s*/)
              .filter(Boolean),
          }
        : { kind: 'request', seq, path, method: req.method, headers, body },
    );
    if (!frame.success || !this.cookie) return denied();
    this.touch();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.finish(seq, true);
        this.send({ kind: 'end', seq });
      }, 60000);
      this.requests.set(seq, {
        resolve,
        timer,
        hostname: url.hostname,
        head: req.method === 'HEAD',
        iframe:
          req.method === 'GET' &&
          req.headers.get('sec-fetch-dest') === 'iframe',
      });
      this.send(frame.data);
    });
  }
}
