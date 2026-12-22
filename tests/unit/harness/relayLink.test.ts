import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRelayLink,
  wsUrlFor,
  type WsLike,
} from '../../../client/harness/remote/relayLink';
import type { RelayFrame } from '../../../shared/harness/remote';

class FakeWs implements WsLike {
  readyState = 0;
  sent: string[] = [];
  private cbs = new Map<string, ((e: { data: unknown }) => void)[]>();
  constructor(
    readonly url: string,
    readonly headers: Record<string, string>,
  ) {}
  send(d: string): void {
    this.sent.push(d);
  }
  close(): void {
    this.fire('close');
  }
  addEventListener(type: string, cb: (e: { data: unknown }) => void): void {
    this.cbs.set(type, [...(this.cbs.get(type) ?? []), cb]);
  }
  fire(type: string, data?: unknown): void {
    if (type === 'open') this.readyState = 1;
    for (const cb of this.cbs.get(type) ?? []) cb({ data });
  }
}

const TOKEN = 'secret-token-123';

function setup() {
  const sockets: FakeWs[] = [];
  const fetch = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(JSON.stringify({ result: { ok: true } }), { status: 200 }),
  );
  const link = createRelayLink({
    origin: 'https://code.ugly.bot',
    token: TOKEN,
    ws: (url, headers) => {
      const s = new FakeWs(url, headers);
      sockets.push(s);
      return s;
    },
    fetch: fetch as unknown as typeof globalThis.fetch,
    log: () => undefined,
  });
  return { link, sockets, fetch };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const frame: RelayFrame = {
  r: 'ugly-code/1',
  kind: 'call',
  computerId: 'mbp-abcd1234',
  callId: 'call-1234-abcd',
  viewerId: 'view-1234-abcd',
  method: 'list',
};

describe('relay link', () => {
  it('sends the token only as a Cookie header and in the auth frame, never in the URL', async () => {
    const { link, sockets, fetch } = setup();
    expect(sockets[0].url).toBe('wss://code.ugly.bot/rpc');
    expect(sockets[0].url).not.toContain(TOKEN);
    expect(sockets[0].headers).toEqual({ Cookie: `auth_token=${TOKEN}` });
    sockets[0].fire('open');
    expect(JSON.parse(sockets[0].sent[0])).toEqual({
      id: 'auth',
      type: 'auth',
      payload: { token: TOKEN },
    });
    await link.post('remoteComputers', {});
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://code.ugly.bot/api/remoteComputers');
    expect(url).not.toContain(TOKEN);
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      'Cookie': `auth_token=${TOKEN}`,
    });
    link.close();
  });

  it('delivers tagged relay frames and ignores everything else', () => {
    const { link, sockets } = setup();
    const got: RelayFrame[] = [];
    link.onFrame((f) => got.push(f));
    sockets[0].fire('open');
    sockets[0].fire(
      'message',
      JSON.stringify({ type: 'pushNotification', data: frame }),
    );
    sockets[0].fire(
      'message',
      JSON.stringify({
        type: 'pushNotification',
        data: { title: 'other', body: 'x' },
      }),
    );
    sockets[0].fire(
      'message',
      JSON.stringify({
        type: 'pushNotification',
        data: { ...frame, method: 'setModel' },
      }),
    );
    sockets[0].fire('message', 'not json');
    const targeted = {
      ...frame,
      r: 'ugly-code/direct/1',
      direct: true,
      targetRun: 'run-0001',
    };
    sockets[0].fire(
      'message',
      JSON.stringify({ type: 'pushNotification', data: targeted }),
    );
    expect(got).toEqual([frame, targeted]);
    link.close();
  });

  it('reconnects with backoff after the socket drops', async () => {
    const { link, sockets } = setup();
    sockets[0].fire('open');
    sockets[0].fire('close');
    expect(link.state()).toBe('closed');
    await vi.advanceTimersByTimeAsync(999);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(2);
    sockets[1].fire('close');
    await vi.advanceTimersByTimeAsync(1999);
    expect(sockets).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(3);
    link.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(3);
  });

  it('a server error becomes a thrown error', async () => {
    const { link, fetch } = setup();
    fetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Forbidden: nope' }), {
        status: 400,
      }),
    );
    await expect(link.post('remoteCall', {})).rejects.toThrow(
      'Forbidden: nope',
    );
    link.close();
  });

  it('uses ws:// for a local origin', () => {
    expect(wsUrlFor('http://localhost:4650')).toBe('ws://localhost:4650/rpc');
  });
});

it('reconnects when a half-open socket stops answering pings and ignores late frames', async () => {
  const { link, sockets } = setup();
  sockets[0].fire('open');
  await vi.advanceTimersByTimeAsync(7000);
  sockets[0].fire('message', JSON.stringify({ type: 'pong' }));
  await vi.advanceTimersByTimeAsync(11000);
  expect(link.state()).toBe('closed');
  await vi.advanceTimersByTimeAsync(1000);
  expect(sockets).toHaveLength(2);
  sockets[0].fire('message', JSON.stringify({ type: 'pong' }));
  await vi.advanceTimersByTimeAsync(17000);
  expect(sockets).toHaveLength(3);
  link.close();
});
