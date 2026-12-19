import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRemoteHost, LEASE_MS, type HostTasks } from '../../../client/harness/remote/remoteHost';
import type { LinkTransport } from '../../../client/harness/remote/relayLink';
import type { RelayFrame } from '../../../shared/harness/remote';
import type { ProxyEvent, ProxySnapshot } from '../../../shared/harness/types';

const ME = 'mbp-abcd1234';

function snap(over: Partial<ProxySnapshot> = {}): ProxySnapshot {
  return {
    sessionId: 's1', cwd: '/w', harness: 'claude', state: 'needs_you', items: [],
    pending: [{ id: 'ap1', toolName: 'Bash', input: { command: 'ls' }, askedAt: 1, canAlwaysAllow: false }],
    streamingText: '', usage: {}, slashCommands: [], model: '', turn: 1, queued: [], ...over,
  };
}

function setup(opts: { live?: string[]; status?: unknown } = {}) {
  let clock = 1_000_000;
  const frameCbs: ((f: RelayFrame) => void)[] = [];
  const openCbs: (() => void)[] = [];
  const posts: { name: string; input: Record<string, unknown> }[] = [];
  const link: LinkTransport = {
    post: vi.fn(async (name: string, input: unknown) => {
      posts.push({ name, input: input as Record<string, unknown> });
      return {};
    }),
    onFrame: (cb) => { frameCbs.push(cb); return () => undefined; },
    onOpen: (cb) => { openCbs.push(cb); return () => undefined; },
    state: () => 'open',
  };
  const listeners = new Map<string, (e: ProxyEvent) => void>();
  const unlisten = vi.fn();
  const calls: { sessionId: string; method: string; payload?: unknown }[] = [];
  const tasks: HostTasks = {
    liveSessions: vi.fn(async () => opts.live ?? ['s1']),
    call: vi.fn(async (sessionId: string, method: string, payload?: unknown) => {
      calls.push({ sessionId, method, payload });
      if (method === 'attach') return snap();
      if (method === 'status') return opts.status ?? { state: 'idle', pending: 0 };
      if (method === 'answer') return { ok: true };
      if (method === 'send') return { ok: true, queued: false };
      return { ok: true };
    }),
    listen: vi.fn((sessionId: string, cb: (e: ProxyEvent) => void) => { listeners.set(sessionId, cb); return unlisten; }),
    start: vi.fn(async () => undefined),
  };
  const host = createRemoteHost({
    link,
    computer: () => ({ id: ME, name: 'Work Mac' }),
    tasks,
    listRows: async () => [{ sessionId: 's1', title: 'Fix leads', repo: 'overhaul', lastActive: 1, status: 'needs_you', pending: 1 }],
    now: () => clock,
    log: () => undefined,
  });
  const call = async (over: Partial<Extract<RelayFrame, { kind: 'call' }>>) => {
    for (const cb of frameCbs) cb({ r: 'ugly-code/1', kind: 'call', computerId: ME, callId: 'call-1234-abcd', viewerId: 'view-1234-abcd', method: 'list', ...over });
    await vi.advanceTimersByTimeAsync(0);
  };
  const replies = () => posts.filter((p) => p.name === 'remoteReply').map((p) => p.input);
  const events = () => posts.filter((p) => p.name === 'remoteEvent').map((p) => p.input);
  return { host, tasks, calls, posts, call, replies, events, listeners, unlisten, openCbs, advance: (ms: number) => { clock += ms; } };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('remote host (computer link)', () => {
  it('registers the computer when the link opens', async () => {
    const h = setup();
    h.openCbs.forEach((cb) => cb());
    await vi.advanceTimersByTimeAsync(0);
    expect(h.posts[0]).toEqual({ name: 'remoteRegisterComputer', input: { computerId: ME, name: 'Work Mac' } });
  });

  it('ignores calls for another computer', async () => {
    const h = setup();
    await h.call({ computerId: 'other-12345678' });
    expect(h.posts).toEqual([]);
  });

  it('list replies with this computer and its sessions', async () => {
    const h = setup();
    await h.call({ method: 'list' });
    expect(h.replies()).toEqual([{ computerId: ME, callId: 'call-1234-abcd', viewerId: 'view-1234-abcd', ok: true, result: { computer: { id: ME, name: 'Work Mac' }, sessions: [expect.objectContaining({ sessionId: 's1' }) as unknown] } }]);
  });

  it('attach replies with the snapshot and opens a lease; no events flow before it', async () => {
    const h = setup();
    expect(h.tasks.listen).not.toHaveBeenCalled();
    await h.call({ method: 'attach', sessionId: 's1' });
    expect(h.replies()[0]).toMatchObject({ ok: true, result: { seq: 0, trimmed: false, snap: { sessionId: 's1', pending: [{ id: 'ap1' }] } } });
    h.listeners.get('s1')?.({ type: 'state', state: 'running' });
    h.listeners.get('s1')?.({ type: 'pending', pending: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.events()).toEqual([
      { computerId: ME, sessionId: 's1', seq: 1, event: { type: 'state', state: 'running' } },
      { computerId: ME, sessionId: 's1', seq: 2, event: { type: 'pending', pending: [] } },
    ]);
  });

  it('send, answer, interrupt and ping go to the session’s proxy task', async () => {
    const h = setup();
    await h.call({ method: 'send', sessionId: 's1', payload: { text: 'hi' } });
    await h.call({ method: 'answer', sessionId: 's1', payload: { approvalId: 'ap1', decision: { behavior: 'allow' } } });
    await h.call({ method: 'interrupt', sessionId: 's1' });
    await h.call({ method: 'ping', sessionId: 's1', payload: { visible: true } });
    expect(h.calls).toEqual([
      { sessionId: 's1', method: 'send', payload: { text: 'hi' } },
      { sessionId: 's1', method: 'answer', payload: { approvalId: 'ap1', decision: { behavior: 'allow' } } },
      { sessionId: 's1', method: 'interrupt', payload: undefined },
      { sessionId: 's1', method: 'ping', payload: { viewerId: 'view-1234-abcd', visible: true, remote: true } },
    ]);
    expect(h.replies().every((r) => r.ok === true)).toBe(true);
  });

  it('a session that is not running, a bad payload and a missing session are refused', async () => {
    const h = setup({ live: [] });
    await h.call({ method: 'attach', sessionId: 's1' });
    await h.call({ method: 'send' });
    expect(h.replies().map((r) => r.ok)).toEqual([false, false]);
    expect(h.replies()[0].error).toMatch(/not running on Work Mac/);
    const g = setup();
    await g.call({ method: 'send', sessionId: 's1', payload: { text: '' } });
    expect(g.replies()[0]).toMatchObject({ ok: false, error: 'Bad send request' });
    expect(g.calls).toEqual([]);
  });

  it('coalesces streaming text to a few frames a second', async () => {
    const h = setup();
    await h.call({ method: 'attach', sessionId: 's1' });
    const emit = h.listeners.get('s1')!;
    for (let i = 1; i <= 20; i++) emit({ type: 'streaming', text: 'x'.repeat(i) });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.events().map((e) => (e.event as { text: string }).text.length)).toEqual([1]);
    await vi.advanceTimersByTimeAsync(250);
    expect(h.events().map((e) => (e.event as { text: string }).text.length)).toEqual([1, 20]);
    emit({ type: 'streaming', text: 'y' });
    emit({ type: 'items', items: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.events().slice(2).map((e) => e.event)).toEqual([{ type: 'streaming', text: 'y' }, { type: 'items', items: [] }]);
  });

  it('a lease ends when the phone stops pinging', async () => {
    const h = setup();
    await h.call({ method: 'attach', sessionId: 's1' });
    h.advance(LEASE_MS + 1);
    await h.host.tick();
    expect(h.unlisten).toHaveBeenCalled();
    expect(h.host.status().watching).toBe(0);
  });

  it('pushes once when a session has waited with nobody looking', async () => {
    const h = setup({ status: { state: 'needs_you', pending: 1, needsYouSince: 1_000_000, lookingNow: false } });
    await h.host.tick();
    expect(h.posts.filter((p) => p.name === 'remoteNotify')).toEqual([]);
    h.advance(15_000);
    await h.host.tick();
    h.advance(15_000);
    await h.host.tick();
    expect(h.posts.filter((p) => p.name === 'remoteNotify')).toEqual([{ name: 'remoteNotify', input: { computerId: ME, sessionId: 's1' } }]);
  });

  it('start resumes a session that is not running and replies', async () => {
    const h = setup();
    await h.call({ method: 'start', payload: { sessionId: 's9' } });
    expect(h.tasks.start).toHaveBeenCalledWith('s9');
    expect(h.replies()[0]).toMatchObject({ ok: true });
  });
});

describe('remoteRows', () => {
  it('newest first, status from live proxies, repo name only', async () => {
    vi.doMock('ugly-app/native', () => ({ native: {}, taskEntryUrl: () => '' }));
    const { remoteRows } = await import('../../../client/harness/remote/computerLink');
    const row = (sessionId: string, lastActive: number) => ({ sessionId, harness: 'claude' as const, title: sessionId, cwd: `/w/${sessionId}-repo`, lastActive, diskBytes: 1, status: 'not_running' as const });
    const out = remoteRows([row('a', 1), row('b', 3), row('c', 2), row('bad/id', 9)], [
      { sessionId: 'b', state: 'needs_you', pending: 2 },
      { sessionId: 'c', state: 'running', pending: 0 },
    ]);
    expect(out).toEqual([
      { sessionId: 'b', title: 'b', repo: 'b-repo', lastActive: 3, status: 'needs_you', pending: 2 },
      { sessionId: 'c', title: 'c', repo: 'c-repo', lastActive: 2, status: 'working', pending: 0 },
      { sessionId: 'a', title: 'a', repo: 'a-repo', lastActive: 1, status: 'not_running', pending: 0 },
    ]);
  });
});
