import {
  FromBrowser,
  type FromDesktop,
  HostGrant,
  loopbackUrl,
  decodeBytes,
  encodeBytes,
  previewOrigin,
  previewResponseHeaders,
  type PreviewAction,
} from '../../../shared/harness/preview';
import { nodeWsFactory, type WsLike } from './relayLink';

// Resolve every request against the single approved loopback origin. No
// arbitrary destinations, credentials, proxy headers, or redirect following.
export function localTarget(base: URL, path: string) {
  const url = new URL(path, base);
  if (
    !path.startsWith('/') ||
    path.startsWith('//') ||
    /[\\\r\n]/.test(path) ||
    url.origin !== base.origin ||
    url.username ||
    url.password ||
    !loopbackUrl(url.href)
  )
    throw new Error('Invalid local preview address.');
  return url;
}
export function approveTarget(url: string, approvedOrigin: string) {
  const base = loopbackUrl(url);
  if (base?.origin !== approvedOrigin)
    throw new Error('Confirm the exact local website first.');
  const port = Number(base.port || (base.protocol === 'https:' ? 443 : 80));
  if (
    (port < 1024 && port !== 80 && port !== 443) ||
    [2375, 2376, 3306, 5432, 6379, 9222, 9229, 27017].includes(port)
  )
    throw new Error('This port is not available for web previews.');
  return base;
}
export async function serveLocal(
  base: URL,
  origin: string,
  request: Extract<FromBrowser, { kind: 'request' }>,
  signal: AbortSignal,
  send: (f: FromDesktop) => void,
) {
  const { seq, path, method, body } = request;
  const headers = new Headers();
  for (const name of [
    'accept',
    'content-type',
    'range',
    'if-none-match',
    'accept-language',
  ]) {
    if (request.headers[name]) headers.set(name, request.headers[name]);
  }
  if (request.headers['sec-fetch-site'] === 'same-origin')
    headers.set('sec-fetch-site', 'same-origin');
  if (method !== 'GET' && method !== 'HEAD') headers.set('origin', base.origin);
  const url = localTarget(base, path);
  const res = await fetch(url, {
    method,
    redirect: 'manual',
    credentials: 'omit',
    headers,
    body: body ? decodeBytes(body) : undefined,
    signal,
  });
  const back: Record<string, string> = {};
  for (const name of previewResponseHeaders) {
    const value = res.headers.get(name);
    if (value) back[name] = value;
  }
  const location = res.headers.get('location');
  if (location) {
    const dest = new URL(location, url);
    if (dest.origin !== base.origin || dest.username || dest.password) {
      await res.body?.cancel();
      throw new Error('The server redirected to another origin.');
    }
    back.location = origin + dest.pathname + dest.search + dest.hash;
  }
  send({ kind: 'response', seq, status: res.status, headers: back });
  const reader = res.body?.getReader();
  if (reader) {
    let size = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.length;
        if (size > 64 * 1024 * 1024) throw new Error('Response too large.');
        for (let i = 0; i < part.value.length; i += 65536)
          send({
            kind: 'chunk',
            seq,
            data: encodeBytes(part.value.subarray(i, i + 65536)),
          });
      }
    } finally {
      await reader.cancel();
    }
  }
  send({ kind: 'end', seq });
}

export function bridgePreview(socket: WsLike, base: URL, origin: string) {
  const active = new Map<number, AbortController>();
  const streams = new Map<number, WebSocket>();
  const send = (msg: FromDesktop) => {
    if (socket.readyState === 1) socket.send(JSON.stringify(msg));
  };
  const close = (seq: number) => {
    active.get(seq)?.abort();
    active.delete(seq);
    const stream = streams.get(seq);
    streams.delete(seq);
    stream?.close();
  };
  const dispose = () => {
    for (const seq of [...active.keys(), ...streams.keys()]) close(seq);
  };
  socket.addEventListener('close', dispose);
  socket.addEventListener('message', (e) => {
    if (typeof e.data !== 'string') return;
    let f: FromBrowser;
    try {
      f = FromBrowser.parse(JSON.parse(e.data));
    } catch {
      socket.close();
      return;
    }
    const { seq } = f;
    if (f.kind === 'end') {
      close(seq);
      return;
    }
    if (f.kind === 'message') {
      const peer = streams.get(seq);
      if (peer?.readyState === 1)
        peer.send(f.binary ? decodeBytes(f.data) : f.data);
      return;
    }
    const fail = () => {
      close(seq);
      send({ seq, kind: 'failure' });
    };
    if (
      active.size + streams.size >= 64 ||
      active.has(seq) ||
      streams.has(seq)
    ) {
      fail();
      return;
    }
    if (f.kind === 'request') {
      const ctrl = new AbortController();
      active.set(seq, ctrl);
      void serveLocal(base, origin, f, ctrl.signal, send)
        .catch(fail)
        .finally(() => {
          active.delete(seq);
        });
      return;
    }
    try {
      const dest = localTarget(base, f.path);
      dest.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
      const peer = new WebSocket(dest.href, f.protocols);
      peer.binaryType = 'arraybuffer';
      streams.set(seq, peer);
      peer.onopen = () => {
        send({ seq, kind: 'upgraded', protocol: peer.protocol });
      };
      peer.onmessage = (event: MessageEvent<unknown>) => {
        const value = event.data;
        const data =
          typeof value === 'string'
            ? value
            : encodeBytes(new Uint8Array(value as ArrayBuffer));
        if (data.length > 384 * 1024) {
          fail();
          return;
        }
        send({ kind: 'message', seq, data, binary: typeof value !== 'string' });
      };
      peer.onerror = fail;
      peer.onclose = () => {
        if (streams.delete(seq)) send({ kind: 'end', seq });
      };
    } catch {
      fail();
    }
  });
  return dispose;
}

export function previewHost(
  register: () => Promise<unknown>,
  open: (url: string) => Promise<void>,
) {
  const tunnels = new Map<
    string,
    { url: string; owner: string; socket: WsLike }
  >();
  let generation = 0;
  return {
    close() {
      generation++;
      for (const { socket } of tunnels.values()) socket.close();
      tunnels.clear();
    },
    async act(owner: string, action: PreviewAction) {
      if (action.action === 'desktop') {
        const tunnel = tunnels.get(action.id);
        if (tunnel?.owner !== owner || tunnel.socket.readyState !== 1)
          throw new Error('Preview closed.');
        await open(tunnel.url);
        return { ok: true };
      }
      if (action.action === 'stop') {
        if (tunnels.get(action.id)?.owner === owner) {
          tunnels.get(action.id)?.socket.close();
          tunnels.delete(action.id);
        }
        return { ok: true };
      }
      const base = approveTarget(action.url, action.approvedOrigin);
      if (tunnels.size >= 4)
        throw new Error('Close another website preview first.');
      const epoch = generation;
      const { id, ticket, hostKey } = HostGrant.parse(await register());
      if (epoch !== generation) throw new Error('Computer disconnected.');
      const socket = nodeWsFactory()(
        'wss://code.ugly.bot/_desktop-preview/' + id,
        { Authorization: 'Bearer ' + hostKey },
      );
      tunnels.set(id, { owner, socket, url: base.href });
      const dispose = bridgePreview(socket, base, previewOrigin(id));
      socket.addEventListener('close', () => {
        tunnels.delete(id);
      });
      await new Promise<void>((resolve, reject) => {
        const fail = () => {
          clearTimeout(timer);
          dispose();
          tunnels.delete(id);
          socket.close();
          reject(
            new Error(
              'Could not connect the preview. Check your computer and retry.',
            ),
          );
        };
        const timer = setTimeout(fail, 8000);
        socket.addEventListener('open', () => {
          clearTimeout(timer);
          resolve();
        });
        socket.addEventListener('error', fail);
      });
      return { id, ticket };
    },
  };
}
