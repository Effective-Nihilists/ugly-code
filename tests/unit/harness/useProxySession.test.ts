// The hook (client/harness/ui/useProxySession.ts) is a thin React shell over
// createSessionController, so the behaviour is tested on the controller (no DOM
// renderer is installed in this repo) and the hook is exercised by the e2e.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSessionController,
  prefillComposer,
  subscribePrefill,
  type SessionDeps,
  type SessionView,
} from '../../../client/harness/ui/sessionController';
import type { ProxyHandle } from '../../../client/harness/proxy/proxyClient';
import type { ProxyEvent, ProxySnapshot } from '../../../shared/harness/types';

function snap(over: Partial<ProxySnapshot> = {}): ProxySnapshot {
  return {
    sessionId: 's1', cwd: '/r', harness: 'claude', state: 'idle', items: [], pending: [],
    streamingText: '', usage: {}, slashCommands: [], model: 'm', turn: 0, queued: [], ...over,
  };
}

function fakeHandle(attach: () => Promise<ProxySnapshot>) {
  let listener: ((e: ProxyEvent) => void) | null = null;
  const unsub = vi.fn(() => { listener = null; });
  const handle: ProxyHandle = {
    id: 'harness:claude:s1',
    attach: vi.fn(attach),
    onEvent: vi.fn((cb) => { listener = cb; return unsub; }),
    send: vi.fn(async () => ({ queued: false })),
    answer: vi.fn(async () => ({ ok: true })),
    interrupt: vi.fn(async () => []),
    setModel: vi.fn(async () => undefined),
    undoTurn: vi.fn(async () => ({ recoveryRef: 'r', restored: [], deleted: [], skipped: [] })),
    undoPreview: vi.fn(async (turn: number) => ({ turn, files: [], skipped: [] })),
    recoveries: vi.fn(async () => []),
    restoreRecovery: vi.fn(async () => ({ recoveryRef: 'r', restored: [], deleted: [], skipped: [] })),
    ping: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
  };
  return { handle, emit: (e: ProxyEvent) => listener?.(e), unsub };
}

function setup(h: ReturnType<typeof fakeHandle>, over: Partial<SessionDeps> = {}) {
  const views: SessionView[] = [];
  const deps: SessionDeps = {
    openProxy: vi.fn(async () => h.handle),
    readHistory: vi.fn(async () => ({ items: [], turn: 0 })),
    claudePath: vi.fn(async () => '/bin/claude'),
    isVisible: () => true,
    ...over,
  };
  return { views, deps, last: () => views[views.length - 1] };
}

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('createSessionController', () => {
  it('watch-only session never calls openProxy', async () => {
    const h = fakeHandle(async () => snap());
    const s = setup(h, { readHistory: vi.fn(async () => ({ items: [{ kind: 'user' as const, id: 'u', turn: 1, text: 'hi' }], turn: 1 })) });
    const c = createSessionController({ sessionId: 's1', cwd: '/r', mode: 'watch', resume: true }, s.deps, (v) => s.views.push(v));
    c.start();
    await flush();
    expect(s.deps.openProxy).not.toHaveBeenCalled();
    expect(s.last().readOnly).toBe(true);
    expect(s.last().handle).toBeNull();
    expect(s.last().snap?.items).toHaveLength(1);
    // re-reads every 2 s while visible, skipping a tick while a read is pending
    await vi.advanceTimersByTimeAsync(2000);
    expect(s.deps.readHistory).toHaveBeenCalledTimes(2);
    c.dispose();
    await vi.advanceTimersByTimeAsync(6000);
    expect(s.deps.readHistory).toHaveBeenCalledTimes(2);
  });

  it('watch mode sends the last stamp and keeps the view when unchanged', async () => {
    const h = fakeHandle(async () => snap());
    const readHistory = vi
      .fn<SessionDeps['readHistory']>()
      .mockResolvedValueOnce({ items: [{ kind: 'user', id: 'u', turn: 1, text: 'hi' }], turn: 1, stamp: { size: 5, mtimeMs: 9 } })
      .mockResolvedValue('unchanged');
    const s = setup(h, { readHistory });
    const c = createSessionController({ sessionId: 's1', cwd: '/r', mode: 'watch', resume: true }, s.deps, (v) => s.views.push(v));
    c.start();
    await flush();
    await vi.advanceTimersByTimeAsync(2000);
    expect(readHistory).toHaveBeenLastCalledWith('s1', '/r', { size: 5, mtimeMs: 9 });
    expect(s.views).toHaveLength(1);
    expect(s.last().snap?.items).toHaveLength(1);
    c.dispose();
  });

  it('a live viewer pings the proxy every minute until disposed', async () => {
    const h = fakeHandle(async () => snap());
    const s = setup(h);
    const c = createSessionController({ sessionId: 's1', cwd: '/r', mode: 'live', resume: true }, s.deps, (v) => s.views.push(v));
    c.start();
    await flush();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.handle.ping).toHaveBeenCalledTimes(2);
    c.dispose();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.handle.ping).toHaveBeenCalledTimes(2);
  });

  it('watch mode skips hidden ticks and pending reads', async () => {
    const h = fakeHandle(async () => snap());
    let resolve: (v: { items: []; turn: number }) => void = () => undefined;
    let visible = true;
    const readHistory = vi.fn(() => new Promise<{ items: []; turn: number }>((r) => { resolve = r; }));
    const s = setup(h, { readHistory, isVisible: () => visible });
    const c = createSessionController({ sessionId: 's1', cwd: '/r', mode: 'watch', resume: true }, s.deps, (v) => s.views.push(v));
    c.start();
    await vi.advanceTimersByTimeAsync(4000);
    expect(readHistory).toHaveBeenCalledTimes(1); // initial read still pending; ticks skipped
    resolve({ items: [], turn: 0 });
    await flush();
    await vi.advanceTimersByTimeAsync(2000);
    expect(readHistory).toHaveBeenCalledTimes(2);
    resolve({ items: [], turn: 0 });
    await flush();
    visible = false;
    await vi.advanceTimersByTimeAsync(6000);
    expect(readHistory).toHaveBeenCalledTimes(2);
    c.dispose();
  });

  it('live session attaches and applies events in order', async () => {
    const h = fakeHandle(async () => snap({ items: [{ kind: 'user', id: 'u1', turn: 1, text: 'go' }], turn: 1 }));
    const s = setup(h);
    const c = createSessionController({ sessionId: 's1', cwd: '/r', mode: 'live', resume: false }, s.deps, (v) => s.views.push(v));
    c.start();
    await flush();
    expect(s.deps.openProxy).toHaveBeenCalledWith({ sessionId: 's1', cwd: '/r', resume: false, claudePath: '/bin/claude' });
    expect(s.last().readOnly).toBe(false);
    h.emit({ type: 'items', items: [{ kind: 'assistant', id: 'a1', turn: 1, text: 'one' }] });
    h.emit({ type: 'items', items: [{ kind: 'assistant', id: 'a1', turn: 1, text: 'one two' }] });
    h.emit({ type: 'state', state: 'running' });
    expect(s.last().snap?.items.map((i) => (i.kind === 'assistant' ? i.text : i.id))).toEqual(['u1', 'one two']);
    expect(s.last().snap?.state).toBe('running');
    c.dispose();
    expect(h.unsub).toHaveBeenCalled();
  });

  it('events arriving before attach resolves are not lost and attach is refreshed', async () => {
    let n = 0;
    const h = fakeHandle(async () => {
      n++;
      // an event lands while the first attach() is in flight; that snapshot is
      // stale, so the controller re-attaches and the second one includes it
      if (n === 1) {
        h.emit({ type: 'state', state: 'running' });
        return snap({ state: 'idle' });
      }
      return snap({ state: 'running', items: [{ kind: 'assistant', id: 'a', turn: 1, text: 'x' }] });
    });
    const s = setup(h);
    const c = createSessionController({ sessionId: 's1', cwd: '/r', mode: 'live', resume: true }, s.deps, (v) => s.views.push(v));
    c.start();
    await flush();
    expect(h.handle.attach).toHaveBeenCalledTimes(2);
    expect(s.last().snap?.state).toBe('running');
    expect(s.last().snap?.items).toHaveLength(1);
    c.dispose();
  });

  it('after the re-attach limit, folds only mergeable buffered events (never state or pending)', async () => {
    let n = 0;
    const h = fakeHandle(async () => {
      n++;
      // every attach races an event, so the limit is reached
      h.emit({ type: 'state', state: 'running' });
      h.emit({ type: 'pending', pending: [{ id: 'old', toolName: 'Bash', input: {}, askedAt: 1, canAlwaysAllow: false }] });
      h.emit({ type: 'usage', usage: { weekPct: 5 } });
      return snap({ state: 'idle', turn: n });
    });
    const s = setup(h);
    const c = createSessionController({ sessionId: 's1', cwd: '/r', mode: 'live', resume: true }, s.deps, (v) => s.views.push(v));
    c.start();
    await flush();
    expect(s.last().snap?.state).toBe('idle');
    expect(s.last().snap?.pending).toEqual([]);
    expect(s.last().snap?.usage.weekPct).toBe(5);
    c.dispose();
  });

  it('dispose before openProxy resolves unsubscribes nothing and never publishes', async () => {
    const h = fakeHandle(async () => snap());
    const s = setup(h);
    const c = createSessionController({ sessionId: 's1', cwd: '/r', mode: 'live', resume: true }, s.deps, (v) => s.views.push(v));
    c.start();
    c.dispose();
    const before = s.views.length;
    await flush();
    expect(s.views.length).toBe(before);
    expect(h.handle.onEvent).not.toHaveBeenCalled();
  });

  it('answer from the card calls handle.answer with the approval id', async () => {
    const h = fakeHandle(async () => snap({ pending: [{ id: 'ap1', toolName: 'Bash', input: { command: 'ls' }, askedAt: 1, canAlwaysAllow: true }], state: 'needs_you' }));
    const s = setup(h);
    const c = createSessionController({ sessionId: 's1', cwd: '/r', mode: 'live', resume: true }, s.deps, (v) => s.views.push(v));
    c.start();
    await flush();
    const view = s.last();
    expect(view.snap?.pending[0].id).toBe('ap1');
    await view.handle?.answer(view.snap?.pending[0].id ?? '', { behavior: 'allow' });
    expect(h.handle.answer).toHaveBeenCalledWith('ap1', { behavior: 'allow' });
    c.dispose();
  });

  it('reports an error instead of throwing when the proxy cannot open', async () => {
    const h = fakeHandle(async () => snap());
    const s = setup(h, { claudePath: vi.fn(async () => null) });
    const c = createSessionController({ sessionId: 's1', cwd: '/r', mode: 'live', resume: true }, s.deps, (v) => s.views.push(v));
    c.start();
    await flush();
    expect(s.last().error).toMatch(/Claude Code/);
    expect(s.deps.openProxy).not.toHaveBeenCalled();
  });
});

describe('prefillComposer', () => {
  it('sets the composer text for that session only', () => {
    const a = vi.fn();
    const b = vi.fn();
    const ua = subscribePrefill('s1', a);
    const ub = subscribePrefill('s2', b);
    prefillComposer('s1', 'I reverted turn 2.');
    expect(a).toHaveBeenCalledWith('I reverted turn 2.');
    expect(b).not.toHaveBeenCalled();
    ua();
    prefillComposer('s1', 'again');
    expect(a).toHaveBeenCalledTimes(1);
    ub();
  });
});
