import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createPageRelay,
  deviceLabel,
  friendlyError,
  NO_ANSWER,
  NOT_CONNECTED,
  NOT_YOURS,
  SIGN_IN_AGAIN,
  type RelayIo,
} from '../../../client/harness/remote/remoteClient';
import {
  openRemoteProxy,
  PHONE_ONLY,
} from '../../../client/harness/remote/remoteProxy';
import type { ProxyEvent, ProxySnapshot } from '../../../shared/harness/types';

vi.mock('ugly-app/native', () => ({ native: {}, taskEntryUrl: () => '' }));

const C = 'mbp-abcd1234';

function setup(delivered: number | null = 1) {
  let n = 0;
  let push: (d: unknown) => void = () => undefined;
  const posts: { name: string; input: Record<string, unknown> }[] = [];
  const io: RelayIo = {
    post: vi.fn(async (name: string, input: unknown) => {
      posts.push({ name, input: input as Record<string, unknown> });
      return { delivered };
    }),
    subscribe: (cb) => {
      push = cb;
      return () => undefined;
    },
    newId: () => `id-0000-${String(++n).padStart(4, '0')}`,
    device: { id: 'dev-0000-phone', label: 'Safari on iPhone' },
  };
  const relay = createPageRelay(io);
  const replyTo = (
    i: number,
    r: { ok: boolean; result?: unknown; error?: string },
    viewerId = relay.viewerId,
  ) => {
    const call = posts[i].input;
    push({
      r: 'ugly-code/1',
      kind: 'reply',
      computerId: C,
      callId: call.callId,
      viewerId,
      ...r,
    });
  };
  const event = (
    seq: number,
    e: ProxyEvent,
    sessionId = 's1',
    run = 'run-0001',
  ) =>
    push({
      r: 'ugly-code/1',
      kind: 'event',
      computerId: C,
      sessionId,
      run,
      seq,
      event: e,
    });
  return { relay, posts, replyTo, event, push: (d: unknown) => push(d) };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function snap(): ProxySnapshot {
  return {
    sessionId: 's1',
    cwd: '/w',
    harness: 'claude',
    state: 'idle',
    items: [],
    pending: [],
    streamingText: '',
    usage: {},
    slashCommands: [],
    model: '',
    turn: 0,
    queued: [],
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('page relay', () => {
  it('a reply resolves only its own call and viewer', async () => {
    const h = setup();
    const p = h.relay.call(C, 'list', {}, z.object({ n: z.number() }));
    await flush();
    h.replyTo(0, { ok: true, result: { n: 1 } }, 'someone-else-0000');
    h.push({
      r: 'ugly-code/1',
      kind: 'reply',
      computerId: C,
      callId: 'other-call-0000',
      viewerId: h.relay.viewerId,
      ok: true,
      result: { n: 2 },
    });
    h.replyTo(0, { ok: true, result: { n: 3 } });
    await expect(p).resolves.toEqual({ n: 3 });
    expect(h.posts[0]).toMatchObject({
      name: 'remoteCall',
      input: {
        computerId: C,
        method: 'list',
        viewerId: h.relay.viewerId,
        device: { id: 'dev-0000-phone', label: 'Safari on iPhone' },
      },
    });
  });

  it('times out when the computer does not answer', async () => {
    const h = setup();
    const p = h.relay.call(C, 'list', {}, z.unknown());
    const done = expect(p).rejects.toThrow(NO_ANSWER);
    await vi.advanceTimersByTimeAsync(12_000);
    await done;
  });

  it('fails at once when no socket got the call', async () => {
    const h = setup(0);
    await expect(h.relay.call(C, 'list', {}, z.unknown())).rejects.toThrow(
      NOT_CONNECTED,
    );
  });

  it('an error reply rejects with its text', async () => {
    const h = setup();
    const p = h.relay.call(C, 'attach', { sessionId: 's1' }, z.unknown());
    await flush();
    h.replyTo(0, {
      ok: false,
      error: 'This session is not running on Work Mac.',
    });
    await expect(p).rejects.toThrow('not running on Work Mac');
  });

  it('a refusal reads as "not your computer"; a sign-in failure as "sign in again"', () => {
    expect(
      friendlyError('Forbidden: this computer is not linked to your account'),
    ).toBe(NOT_YOURS);
    expect(friendlyError('Unauthorized')).toBe(SIGN_IN_AGAIN);
    expect(friendlyError("[Router] 'remoteCall' requires authentication")).toBe(
      SIGN_IN_AGAIN,
    );
  });

  it('labels the phone by browser and device', () => {
    expect(
      deviceLabel(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('Safari on iPhone');
    expect(
      deviceLabel(
        'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36',
      ),
    ).toBe('Chrome on Android');
    expect(
      deviceLabel(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
      ),
    ).toBe('Chrome on Mac');
    expect(deviceLabel('')).toBe('A browser');
  });
});

describe('remote proxy handle', () => {
  it('applies only events newer than the snapshot, in order, and re-attaches on a gap', async () => {
    const h = setup();
    const onGap = vi.fn();
    const handle = openRemoteProxy({
      relay: h.relay,
      computerId: C,
      sessionId: 's1',
      onGap,
    });
    const got: ProxyEvent[] = [];
    handle.onEvent((e) => got.push(e));
    const a = handle.attach();
    await flush();
    h.event(3, { type: 'streaming', text: 'old' });
    h.event(4, { type: 'streaming', text: 'new' });
    h.replyTo(0, {
      ok: true,
      result: { snap: snap(), seq: 3, run: 'run-0001', trimmed: false },
    });
    await expect(a).resolves.toMatchObject({ sessionId: 's1' });
    expect(got).toEqual([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(got).toEqual([{ type: 'streaming', text: 'new' }]);
    h.event(5, { type: 'state', state: 'running' });
    h.event(5, { type: 'state', state: 'running' });
    h.event(9, { type: 'state', state: 'idle' });
    h.event(6, { type: 'state', state: 'idle' }, 'other-session');
    expect(got).toHaveLength(2);
    expect(onGap).toHaveBeenCalledTimes(1);
  });

  it('events from another run of the computer link mean a re-attach, not silence', async () => {
    const h = setup();
    const onGap = vi.fn();
    const handle = openRemoteProxy({
      relay: h.relay,
      computerId: C,
      sessionId: 's1',
      onGap,
    });
    const got: ProxyEvent[] = [];
    handle.onEvent((e) => got.push(e));
    const a = handle.attach();
    await flush();
    h.replyTo(0, {
      ok: true,
      result: { snap: snap(), seq: 50, run: 'run-0001', trimmed: false },
    });
    await a;
    // The link restarted: its counter starts again at 1 under a new run id.
    h.event(1, { type: 'state', state: 'running' }, 's1', 'run-0002');
    expect(got).toEqual([]);
    expect(onGap).toHaveBeenCalledTimes(1);
  });

  it('send, answer and ping go over the relay; undo does not', async () => {
    const h = setup();
    const handle = openRemoteProxy({
      relay: h.relay,
      computerId: C,
      sessionId: 's1',
      onGap: () => undefined,
    });
    const s = handle.send('hi');
    await flush();
    h.replyTo(0, { ok: true, result: { ok: true, queued: true } });
    await expect(s).resolves.toEqual({ queued: true });
    const an = handle.answer('ap1', { behavior: 'allow' });
    await flush();
    h.replyTo(1, { ok: true, result: { ok: true } });
    await expect(an).resolves.toEqual({ ok: true });
    expect(h.posts.map((p) => [p.input.method, p.input.payload])).toEqual([
      ['send', { text: 'hi' }],
      ['answer', { approvalId: 'ap1', decision: { behavior: 'allow' } }],
    ]);
    await expect(handle.undoTurn(1)).rejects.toThrow(PHONE_ONLY);
    await expect(handle.stop()).rejects.toThrow(PHONE_ONLY);
  });
});
