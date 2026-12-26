// The computer link's connection to the app server (runs in a Studio task, in
// Node). One outbound WebSocket receives relay frames (the server pushes them as
// `pushNotification` frames to every socket of this user); calls to the server go
// out as `POST /api/<name>`. Both carry the user's session token only as the
// `auth_token` cookie header and in the socket's `auth` frame: never in a URL.
import { z } from 'zod';
import {
  DIRECT_TAG,
  RELAY_TAG,
  RelayFrameSchema,
  type RelayFrame,
} from '../../../shared/harness/remote';

export interface WsLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: 'open' | 'close' | 'error', cb: () => void): void;
  addEventListener(type: 'message', cb: (e: { data: unknown }) => void): void;
}

/** Opens a WebSocket with request headers (Node 22's global WebSocket accepts `{ headers }`). */
export type WsFactory = (
  url: string,
  headers: Record<string, string>,
) => WsLike;

export type LinkState = 'connecting' | 'open' | 'closed';

export interface LinkTransport {
  post(name: string, input: unknown): Promise<unknown>;
  onFrame(cb: (f: RelayFrame) => void): () => void;
  onOpen(cb: () => void): () => void;
  state(): LinkState;
}

export interface RelayLink extends LinkTransport {
  close(): void;
}

const OPEN = 1;
// Discover a stale connection before the phone's 12s call deadline.
const PING_MS = 7_000;
const MAX_BACKOFF_MS = 30_000;

const ServerFrameSchema = z.object({
  type: z.string(),
  data: z.unknown().optional(),
});
const ApiReplySchema = z.object({
  result: z.unknown().optional(),
  error: z.string().optional(),
});

export function wsUrlFor(origin: string): string {
  const u = new URL(origin);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = '/rpc';
  u.search = '';
  return u.toString();
}

export function createRelayLink(o: {
  origin: string;
  token: string;
  ws: WsFactory;
  fetch: typeof fetch;
  onDisconnect?: () => void;
  log?: (message: string) => void;
}): RelayLink {
  const log =
    o.log ??
    ((m: string): void => {
      console.warn(m);
    });
  const frameCbs = new Set<(f: RelayFrame) => void>();
  const openCbs = new Set<() => void>();
  const cookie = `auth_token=${o.token}`;
  let ws: WsLike | null = null;
  let state: LinkState = 'connecting';
  let closed = false;
  let attempts = 0;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let ping: ReturnType<typeof setInterval> | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;

  const onMessage = (raw: unknown): void => {
    if (typeof raw !== 'string') return;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return;
    }
    const msg = ServerFrameSchema.safeParse(json);
    if (!msg.success) return;
    if (msg.data.type === 'ready') attempts = 0;
    if (msg.data.type !== 'pushNotification') return;
    const d = msg.data.data;
    // Other pushes for this user are not ours; only tagged frames are parsed.
    if (
      typeof d !== 'object' ||
      d === null ||
      !('r' in d) ||
      (d.r !== RELAY_TAG && d.r !== DIRECT_TAG)
    )
      return;
    const f = RelayFrameSchema.safeParse(d);
    if (!f.success) {
      log(`remote link: dropped a malformed relay frame: ${f.error.message}`);
      return;
    }
    for (const cb of frameCbs) cb(f.data);
  };

  const connect = (): void => {
    if (closed) return;
    state = 'connecting';
    let sock: WsLike;
    try {
      sock = o.ws(wsUrlFor(o.origin), { Cookie: cookie });
    } catch (e) {
      log(
        `remote link: could not open the socket: ${e instanceof Error ? e.message : String(e)}`,
      );
      scheduleRetry();
      return;
    }
    ws = sock;
    const down = (): void => {
      if (ws !== sock) return;
      ws = null;
      state = 'closed';
      o.onDisconnect?.();
      clearTimeout(deadline);
      if (ping !== null) clearInterval(ping);
      ping = null;
      scheduleRetry();
    };
    const expire = () => {
      if (ws !== sock) return;
      log('remote link: socket unresponsive, reconnecting');
      down();
      sock.close();
    };
    // A sleep or network switch can leave a socket open with no more frames.
    deadline = setTimeout(expire, 15_000);
    sock.addEventListener('open', () => {
      if (ws !== sock) return;
      clearTimeout(deadline);
      state = 'open';
      sock.send(
        JSON.stringify({
          id: 'auth',
          type: 'auth',
          payload: { token: o.token },
        }),
      );
      ping = setInterval(() => {
        if (ws !== sock) return;
        if (sock.readyState !== OPEN) {
          expire();
          return;
        }
        deadline = setTimeout(expire, 4_000);
        sock.send(JSON.stringify({ type: 'ping', data: {} }));
      }, PING_MS);
      for (const cb of openCbs) cb();
    });
    sock.addEventListener('message', (e) => {
      if (ws !== sock) return;
      clearTimeout(deadline);
      onMessage(e.data);
    });
    sock.addEventListener('close', down);
    sock.addEventListener('error', down);
  };

  const scheduleRetry = (): void => {
    if (closed || retry !== null) return;
    const wait = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempts);
    attempts++;
    retry = setTimeout(() => {
      retry = null;
      connect();
    }, wait);
  };

  connect();

  return {
    async post(name, input) {
      const res = await o.fetch(`${o.origin.replace(/\/$/, '')}/api/${name}`, {
        method: 'POST',
        // One stuck request would block every subsequent event for this session.
        signal: AbortSignal.timeout(10_000),
        headers: { 'Content-Type': 'application/json', 'Cookie': cookie },
        body: JSON.stringify({ input }),
      });
      const parsed = ApiReplySchema.safeParse(
        await res.json().catch(() => ({})),
      );
      const body = parsed.success ? parsed.data : {};
      if (!res.ok || body.error !== undefined)
        throw new Error(body.error ?? `${name} failed (${res.status})`);
      return body.result;
    },
    onFrame(cb) {
      frameCbs.add(cb);
      return () => frameCbs.delete(cb);
    },
    onOpen(cb) {
      openCbs.add(cb);
      return () => openCbs.delete(cb);
    },
    state: () => state,
    close() {
      closed = true;
      if (retry !== null) clearTimeout(retry);
      clearTimeout(deadline);
      if (ping !== null) clearInterval(ping);
      ws?.close();
      ws = null;
      state = 'closed';
    },
  };
}

/** The real factory for a Node task: Node 22's global WebSocket takes `{ headers }`. */
export function nodeWsFactory(): WsFactory {
  // The DOM typing of WebSocket has no init object; Node's (undici) constructor does.
  const Ctor = globalThis.WebSocket as unknown as new (
    url: string,
    init: { headers: Record<string, string> },
  ) => WsLike;
  return (url, headers) => new Ctor(url, { headers });
}
