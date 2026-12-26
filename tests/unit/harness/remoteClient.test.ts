import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createPageRelay,
  friendlyError,
  NO_ANSWER,
  NOT_CONNECTED,
  NOT_YOURS,
  SIGN_IN_AGAIN,
  type RelayIo,
} from '../../../client/harness/remote/remoteClient';
import {
  openRemoteProxy,
  sendRemoteMessage,
  PHONE_ONLY,
} from '../../../client/harness/remote/remoteProxy';
import type { ProxyEvent, ProxySnapshot } from '../../../shared/harness/types';

vi.mock('ugly-app/native', () => ({ native: {}, taskEntryUrl: () => '' }));

vi.mock('../../../shared/Build', () => ({ buildId: '1900000000000' }));
vi.mock('../../../shared/TaskBuilds.json', () => ({
  default: { 'harness-index': { id: '1800000000000' } },
}));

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
        uiBuildId: '1800000000000',
        computerId: C,
        method: 'list',
        viewerId: h.relay.viewerId,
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
    const rejected = expect(p).rejects.toThrow('not running on Work Mac');
    await vi.advanceTimersByTimeAsync(500);
    await rejected;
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
      result: {
        snap: snap(),
        seq: 3,
        run: 'run-0001',
        trimmed: false,
        direct: true,
      },
    });
    await expect(a).resolves.toMatchObject({ sessionId: 's1' });
    expect(got).toEqual([]);
    h.event(5, { type: 'state', state: 'running' });
    await vi.advanceTimersByTimeAsync(0);
    expect(got).toEqual([
      { type: 'streaming', text: 'new' },
      { type: 'state', state: 'running' },
    ]);
    expect(onGap).not.toHaveBeenCalled();
    h.event(5, { type: 'state', state: 'running' });
    h.event(9, { type: 'state', state: 'idle' });
    h.event(6, { type: 'state', state: 'idle' }, 'other-session');
    expect(got).toHaveLength(2);
    expect(onGap).toHaveBeenCalledTimes(1);
  });

  it('detects a missed final event on a visible ping', async () => {
    const h = setup();
    const onGap = vi.fn();
    const handle = openRemoteProxy({
      relay: h.relay,
      computerId: C,
      sessionId: 's1',
      onGap,
    });
    const a = handle.attach();
    await flush();
    h.replyTo(0, {
      ok: true,
      result: {
        snap: snap(),
        seq: 3,
        run: 'run-0001',
        trimmed: false,
        direct: true,
      },
    });
    await a;
    const ping = handle.ping({ viewerId: 'viewer', visible: true });
    await flush();
    h.replyTo(1, { ok: true, result: { ok: true, seq: 4, run: 'run-0001' } });
    await ping;
    expect(onGap).toHaveBeenCalledTimes(1);
  });

  it('selects one link and rediscovers a desktop after that link fails', async () => {
    const h = setup();
    const onGap = vi.fn();
    const handle = openRemoteProxy({
      relay: h.relay,
      computerId: C,
      sessionId: 's1',
      onGap,
    });
    const a = handle.attach();
    await flush();
    h.replyTo(0, {
      ok: true,
      result: {
        snap: snap(),
        seq: 50,
        run: 'run-0001',
        trimmed: false,
        supportsTargetRun: true,
        direct: true,
      },
    });
    await a;
    h.event(1, { type: 'state', state: 'running' }, 's1', 'run-0002');
    expect(onGap).not.toHaveBeenCalled();
    const sent = handle.send('hi');
    await flush();
    expect(h.posts[1]?.input.targetRun).toBe('run-0001');
    h.replyTo(1, { ok: true, result: { ok: true } });
    await sent;
    const ping = expect(handle.ping()).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(60000);
    await ping;
    expect(onGap).toHaveBeenCalledTimes(1);
    const b = handle.attach();
    await flush();
    expect(h.posts[3]?.input.targetRun).toBeUndefined();
    h.replyTo(3, {
      ok: true,
      result: {
        snap: snap(),
        seq: 2,
        run: 'run-0002',
        trimmed: false,
        supportsTargetRun: true,
      },
    });
    await vi.advanceTimersByTimeAsync(500);
    await b;
    const legacyPing = handle.ping();
    await flush();
    expect(h.posts[4].input.targetRun).toBe('run-0002');
    expect(h.posts[4].input.direct).toBeUndefined();
    h.replyTo(4, { ok: true, result: { ok: true, run: 'run-0002', seq: 2 } });
    await legacyPing;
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
    await vi.advanceTimersByTimeAsync(500);
    await a;
    // The link restarted: its counter starts again at 1 under a new run id.
    h.event(1, { type: 'state', state: 'running' }, 's1', 'run-0002');
    expect(got).toEqual([]);
    expect(onGap).toHaveBeenCalledTimes(1);
  });

  it('never broadcasts a saved-session send through legacy links', async () => {
    const h = setup();
    const sent = expect(
      sendRemoteMessage(h.relay, C, 's1', 'hi'),
    ).rejects.toThrow('not sent');
    await flush();
    h.replyTo(0, {
      ok: true,
      result: { snap: snap(), seq: 1, run: 'run-0001', trimmed: false },
    });
    await vi.advanceTimersByTimeAsync(500);
    await sent;
    expect(h.posts.map((p) => p.input.method)).toEqual(['attach']);
  });

  it('send, answer and ping go over the relay; undo does not', async () => {
    const h = setup();
    const handle = openRemoteProxy({
      relay: h.relay,
      computerId: C,
      sessionId: 's1',
      onGap: () => undefined,
    });
    const discovery = handle.attach();
    await flush();
    h.replyTo(0, {
      ok: true,
      result: { snap: snap(), seq: 0, run: 'run-0001', trimmed: false },
    });
    h.replyTo(0, {
      ok: true,
      result: {
        snap: snap(),
        seq: 0,
        run: 'run-0002',
        trimmed: false,
        direct: true,
      },
    });
    await discovery;
    const s = handle.send('hi');
    await flush();
    expect(h.posts[1].input).toMatchObject({
      direct: true,
      targetRun: 'run-0002',
    });
    h.replyTo(1, { ok: true, result: { ok: true, queued: true } });
    await expect(s).resolves.toEqual({ queued: true });
    const an = handle.answer('ap1', { behavior: 'allow' });
    await flush();
    h.replyTo(2, { ok: true, result: { ok: true } });
    await expect(an).resolves.toEqual({ ok: true });
    expect(
      h.posts.slice(1).map((p) => [p.input.method, p.input.payload]),
    ).toEqual([
      ['send', { text: 'hi' }],
      ['answer', { approvalId: 'ap1', decision: { behavior: 'allow' } }],
    ]);
    await expect(handle.stop()).rejects.toThrow(PHONE_ONLY);
  });
});

it('bounds a list call even when its HTTP acknowledgment hangs', async () => {
  const relay = createPageRelay({
    newId: () => 'id',
    subscribe: () => () => undefined,
    post: () => new Promise(() => {}),
  });
  const result = expect(
    relay.call(C, 'list', { timeoutMs: 1000 }, z.unknown()),
  ).rejects.toThrow(NO_ANSWER);
  await vi.advanceTimersByTimeAsync(1000);
  await result;
});
