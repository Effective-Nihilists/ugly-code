// The hook (client/harness/ui/useProxySession.ts) is a thin React shell over
// createSessionController, so the behaviour is tested on the controller (no DOM
// renderer is installed in this repo) and the hook is exercised by the e2e.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSessionController,
  appendComposer,
  joinAppend,
  prefillComposer,
  stashDraft,
  subscribePrefill,
  takeDraft,
  type SessionDeps,
  type SessionView,
} from '../../../client/harness/ui/sessionController';
import type { ProxyHandle } from '../../../client/harness/proxy/proxyClient';
import { CLAUDE_INSTALLING } from '../../../client/studio/agent/claudeCliInstall';
import {
  CODEX_INSTALLING,
  CODEX_NOT_FOUND,
} from '../../../client/studio/agent/codexCliCopy';
import { StatusSchema } from '../../../shared/harness/schemas';
import type { ProxyEvent, ProxySnapshot } from '../../../shared/harness/types';

function snap(over: Partial<ProxySnapshot> = {}): ProxySnapshot {
  return {
    sessionId: 's1',
    cwd: '/r',
    harness: 'claude',
    state: 'idle',
    items: [],
    pending: [],
    streamingText: '',
    usage: {},
    slashCommands: [],
    model: 'm',
    turn: 0,
    queued: [],
    ...over,
  };
}

function fakeHandle(attach: () => Promise<ProxySnapshot>) {
  let listener: ((e: ProxyEvent) => void) | null = null;
  const unsub = vi.fn(() => {
    listener = null;
  });
  const handle: ProxyHandle = {
    id: 'harness:claude:s1',
    attach: vi.fn(attach),
    onEvent: vi.fn((cb) => {
      listener = cb;
      return unsub;
    }),
    send: vi.fn(async () => ({ queued: false })),
    answer: vi.fn(async () => ({ ok: true })),
    interrupt: vi.fn(async () => []),
    setModel: vi.fn(async () => undefined),
    undoTurn: vi.fn(async () => ({
      recoveryRef: 'r',
      restored: [],
      deleted: [],
      skipped: [],
    })),
    undoPreview: vi.fn(async (turn: number) => ({
      turn,
      files: [],
      skipped: [],
    })),
    recoveries: vi.fn(async () => []),
    restoreRecovery: vi.fn(async () => ({
      recoveryRef: 'r',
      restored: [],
      deleted: [],
      skipped: [],
    })),
    ping: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    subagent: vi.fn(async () => []),
    stopSubagent: vi.fn(async () => ({ ok: false })),
  };
  return { handle, emit: (e: ProxyEvent) => listener?.(e), unsub };
}

function setup(
  h: ReturnType<typeof fakeHandle>,
  over: Partial<SessionDeps> = {},
) {
  const views: SessionView[] = [];
  const deps: SessionDeps = {
    openProxy: vi.fn(async () => h.handle),
    cliPath: vi.fn(async () => ({ path: '/bin/claude' })),
    ...over,
  };
  return { views, deps, last: () => views[views.length - 1] };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('createSessionController', () => {
  const cursor = (seq: number, run = 'first') => ({ run, seq });
  it('detects a lost last reply even if idle never changed, and rebinds the listener once', async () => {
    let current = snap({ cursor: cursor(2) });
    const h = fakeHandle(async () => current);
    const s = setup(h);
    const c = createSessionController(
      { sessionId: 's1', cwd: '/r', resume: true },
      s.deps,
      (v) => s.views.push(v),
    );
    c.start();
    await flush();
    const status = { sessionId: 's1', state: 'idle' as const, pending: 0 };
    c.check({ ...status, cursor: cursor(2) });
    expect(h.handle.attach).toHaveBeenCalledTimes(1);
    current = snap({
      cursor: cursor(6),
      items: [{ kind: 'assistant', id: 'a', text: 'done', turn: 1 }],
    });
    c.check({ ...status, cursor: cursor(6) });
    c.check({ ...status, cursor: cursor(6) });
    h.emit({ type: 'state', state: 'running', cursor: cursor(7) });
    await flush();
    expect(h.handle.attach).toHaveBeenCalledTimes(2);
    expect(h.handle.onEvent).toHaveBeenCalledTimes(2);
    expect(s.last().snap?.items).toEqual(current.items);
    expect(s.last().snap?.state).toBe('running');
    h.emit({ type: 'state', state: 'idle', cursor: cursor(6) });
    expect(s.last().snap?.state).toBe('running');
    expect(h.handle.send).not.toHaveBeenCalled();
    c.dispose();
  });

  it('repairs a gap before a later event can hide it and handles restarted task numbers', async () => {
    let current = snap({ cursor: cursor(1) });
    const h = fakeHandle(async () => current);
    const s = setup(h);
    const c = createSessionController(
      { sessionId: 's1', cwd: '/r', resume: true },
      s.deps,
      (v) => s.views.push(v),
    );
    c.start();
    await flush();
    current = snap({
      cursor: cursor(3),
      items: [{ kind: 'assistant', id: 'a', text: 'missed', turn: 1 }],
    });
    h.emit({ type: 'state', state: 'idle', cursor: cursor(3) });
    await flush();
    expect(s.last().snap).toEqual(current);
    current = snap({ cursor: cursor(0, 'second'), state: 'running' });
    vi.mocked(h.handle.ping).mockResolvedValue(cursor(0, 'second'));
    await vi.advanceTimersByTimeAsync(15000);
    expect(s.last().snap).toEqual(current);
    c.dispose();
  });

  it('uses completion time to recover a legacy task with no cursor', async () => {
    let current = snap();
    const h = fakeHandle(async () => current);
    const s = setup(h);
    const c = createSessionController(
      { sessionId: 's1', cwd: '/r', resume: true },
      s.deps,
      (v) => s.views.push(v),
    );
    c.start();
    await flush();
    current = snap({ turn: 2 });
    c.check({
      sessionId: 's1',
      state: 'idle',
      pending: 0,
      lastTurnEndedAt: 42,
    });
    await flush();
    expect(s.last().snap).toEqual(current);
    c.dispose();
  });

  it('recovers a missing desktop prompt and never overwrites newer events', async () => {
    let current = snap();
    const h = fakeHandle(async () => current);
    const s = setup(h);
    const c = createSessionController(
      { sessionId: 's1', cwd: '/r', resume: true },
      s.deps,
      (v) => s.views.push(v),
    );
    c.start();
    await flush();
    current = snap({
      items: [{ id: 'sent', kind: 'user', turn: 1, text: 'hello' }],
    });
    c.refresh();
    await flush();
    expect(s.last().snap?.items).toEqual(current.items);
    c.refresh();
    h.emit({ type: 'state', state: 'running' });
    await flush();
    expect(s.last().snap?.state).toBe('running');
    c.dispose();
  });

  it('a session with a transcript opens through a resuming proxy', async () => {
    const h = fakeHandle(async () =>
      snap({
        items: [{ kind: 'user', id: 'u1', turn: 1, text: 'from the terminal' }],
        turn: 1,
      }),
    );
    const s = setup(h);
    const c = createSessionController(
      { sessionId: 's1', cwd: '/r', resume: true },
      s.deps,
      (v) => s.views.push(v),
    );
    c.start();
    await flush();
    expect(s.deps.openProxy).toHaveBeenCalledWith({
      sessionId: 's1',
      cwd: '/r',
      resume: true,
      harness: 'claude',
      cliPath: '/bin/claude',
    });
    expect(s.last().handle).toBe(h.handle);
    expect(s.last().snap?.items).toHaveLength(1);
    c.dispose();
  });

  it('keeps the chat running on deployment and stops retries on a real task mismatch', async () => {
    const target = new EventTarget();
    vi.stubGlobal('window', target);
    try {
      const h = fakeHandle(async () => snap());
      const s = setup(h, {
        looking: { now: () => true, subscribe: () => () => undefined },
      });
      const c = createSessionController(
        { sessionId: 's1', cwd: '/r', resume: true },
        s.deps,
        (v) => s.views.push(v),
      );
      c.start();
      await flush();
      target.dispatchEvent(new Event('version-mismatch'));
      await vi.advanceTimersByTimeAsync(15000);
      expect(h.handle.ping).toHaveBeenCalledTimes(2);
      target.dispatchEvent(new Event('task-upgrade-required'));
      await vi.advanceTimersByTimeAsync(60000);
      expect(h.handle.ping).toHaveBeenCalledTimes(2);
      expect(h.handle.attach).toHaveBeenCalledTimes(1);
      expect(s.views.at(-1)?.snap?.sessionId).toBe('s1');
      expect(s.views.at(-1)?.error).toBeUndefined();
      c.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('a live viewer pings the proxy at once and every 15 s until disposed, saying whether it is looking', async () => {
    const h = fakeHandle(async () => snap());
    let looking = true;
    let changed: (() => void) | null = null;
    const s = setup(h, {
      looking: {
        now: () => looking,
        subscribe: (cb) => {
          changed = cb;
          return () => {
            changed = null;
          };
        },
      },
    });
    const c = createSessionController(
      { sessionId: 's1', cwd: '/r', resume: true },
      s.deps,
      (v) => s.views.push(v),
    );
    c.start();
    await flush();
    expect(h.handle.ping).toHaveBeenCalledTimes(1);
    expect(h.handle.ping).toHaveBeenLastCalledWith({
      viewerId: expect.any(String) as string,
      visible: true,
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(h.handle.ping).toHaveBeenCalledTimes(3);
    looking = false;
    changed?.();
    expect(h.handle.ping).toHaveBeenCalledTimes(4);
    expect(h.handle.ping).toHaveBeenLastCalledWith({
      viewerId: expect.any(String) as string,
      visible: false,
    });
    c.dispose();
    expect(changed).toBeNull();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.handle.ping).toHaveBeenCalledTimes(4);
  });

  it('live session attaches and applies events in order', async () => {
    const h = fakeHandle(async () =>
      snap({
        items: [{ kind: 'user', id: 'u1', turn: 1, text: 'go' }],
        turn: 1,
      }),
    );
    const s = setup(h);
    const c = createSessionController(
      { sessionId: 's1', cwd: '/r', resume: false },
      s.deps,
      (v) => s.views.push(v),
    );
    c.start();
    await flush();
    expect(s.deps.openProxy).toHaveBeenCalledWith({
      sessionId: 's1',
      cwd: '/r',
      resume: false,
      harness: 'claude',
      cliPath: '/bin/claude',
    });
    h.emit({
      type: 'items',
      items: [{ kind: 'assistant', id: 'a1', turn: 1, text: 'one' }],
    });
    h.emit({
      type: 'items',
      items: [{ kind: 'assistant', id: 'a1', turn: 1, text: 'one two' }],
    });
    h.emit({ type: 'state', state: 'running' });
    expect(
      s.last().snap?.items.map((i) => (i.kind === 'assistant' ? i.text : i.id)),
    ).toEqual(['u1', 'one two']);
    expect(s.last().snap?.state).toBe('running');
    c.dispose();
    expect(h.unsub).toHaveBeenCalled();
  });

  it('sub-agent events neither trigger a re-attach nor change the snapshot', async () => {
    const h = fakeHandle(async () => {
      h.emit({
        type: 'subItems',
        toolUseId: 'T1',
        items: [{ kind: 'assistant', id: 'x', turn: 0, text: 'sub' }],
      });
      return snap();
    });
    const s = setup(h);
    const c = createSessionController(
      { sessionId: 's1', cwd: '/r', resume: true },
      s.deps,
      (v) => s.views.push(v),
    );
    c.start();
    await flush();
    expect(h.handle.attach).toHaveBeenCalledTimes(1);
    const before = s.views.length;
    h.emit({
      type: 'subItems',
      toolUseId: 'T1',
      items: [{ kind: 'assistant', id: 'y', turn: 0, text: 'sub' }],
    });
    expect(s.views.length).toBe(before);
    expect(s.last().snap?.items).toEqual([]);
    c.dispose();
  });

  it('a nested sub-agent card in subItems updates nestedAgents', async () => {
    const h = fakeHandle(async () => snap());
    const s = setup(h);
    const c = createSessionController(
      { sessionId: 's1', cwd: '/r', resume: true },
      s.deps,
      (v) => s.views.push(v),
    );
    c.start();
    await flush();
    h.emit({
      type: 'subItems',
      toolUseId: 'T1',
      items: [
        {
          kind: 'subagent',
          id: 'T2',
          turn: 0,
          description: 'Inner',
          prompt: 'p',
          background: false,
          status: 'running',
          toolUses: 0,
        },
      ],
    });
    expect(s.last().snap?.nestedAgents?.map((a) => a.id)).toEqual(['T2']);
    c.dispose();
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
      return snap({
        state: 'running',
        items: [{ kind: 'assistant', id: 'a', turn: 1, text: 'x' }],
      });
    });
    const s = setup(h);
    const c = createSessionController(
      { sessionId: 's1', cwd: '/r', resume: true },
      s.deps,
      (v) => s.views.push(v),
    );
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
      h.emit({
        type: 'pending',
        pending: [
          {
            id: 'old',
            toolName: 'Bash',
            input: {},
            askedAt: 1,
            canAlwaysAllow: false,
          },
        ],
      });
      h.emit({ type: 'usage', usage: { weekPct: 5 } });
      return snap({ state: 'idle', turn: n });
    });
    const s = setup(h);
    const c = createSessionController(
      { sessionId: 's1', cwd: '/r', resume: true },
      s.deps,
      (v) => s.views.push(v),
    );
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
    const c = createSessionController(
      { sessionId: 's1', cwd: '/r', resume: true },
      s.deps,
      (v) => s.views.push(v),
    );
    c.start();
    c.dispose();
    const before = s.views.length;
    await flush();
    expect(s.views.length).toBe(before);
    expect(h.handle.onEvent).not.toHaveBeenCalled();
  });

  it('answer from the card calls handle.answer with the approval id', async () => {
    const h = fakeHandle(async () =>
      snap({
        pending: [
          {
            id: 'ap1',
            toolName: 'Bash',
            input: { command: 'ls' },
            askedAt: 1,
            canAlwaysAllow: true,
          },
        ],
        state: 'needs_you',
      }),
    );
    const s = setup(h);
    const c = createSessionController(
      { sessionId: 's1', cwd: '/r', resume: true },
      s.deps,
      (v) => s.views.push(v),
    );
    c.start();
    await flush();
    const view = s.last();
    expect(view.snap?.pending[0].id).toBe('ap1');
    await view.handle?.answer(view.snap?.pending[0].id ?? '', {
      behavior: 'allow',
    });
    expect(h.handle.answer).toHaveBeenCalledWith('ap1', { behavior: 'allow' });
    c.dispose();
  });

  it('reports an error instead of throwing when the proxy cannot open', async () => {
    const h = fakeHandle(async () => snap());
    const s = setup(h, {
      cliPath: vi.fn(async () => ({
        path: null,
        failure: 'Claude Code was not found on this computer.',
      })),
    });
    const c = createSessionController(
      { sessionId: 's1', cwd: '/r', resume: true },
      s.deps,
      (v) => s.views.push(v),
    );
    c.start();
    await flush();
    expect(s.last().error).toMatch(/Claude Code/);
    expect(s.deps.openProxy).not.toHaveBeenCalled();
  });
});

describe('createSessionController installs Claude Code', () => {
  it('shows the installing notice, then opens the proxy with the installed path', async () => {
    const h = fakeHandle(async () => snap());
    let finish: (r: { path: string | null }) => void = () => undefined;
    const s = setup(h, {
      cliPath: vi.fn(
        (_h: string, _cwd: string, onInstalling: () => void) =>
          new Promise<{ path: string | null }>((resolve) => {
            onInstalling();
            finish = resolve;
          }),
      ),
    });
    const c = createSessionController(
      { sessionId: 's1', cwd: '/r', resume: false },
      s.deps,
      (v) => s.views.push(v),
    );
    c.start();
    await flush();
    expect(s.last().notice).toBe(CLAUDE_INSTALLING);
    expect(s.last().error).toBeUndefined();
    expect(s.deps.openProxy).not.toHaveBeenCalled();
    let noticeAtOpen: string | undefined = 'unset';
    vi.mocked(s.deps.openProxy).mockImplementationOnce(async () => {
      noticeAtOpen = s.last().notice;
      return h.handle;
    });
    finish({ path: '/h/.local/bin/claude' });
    await flush();
    expect(noticeAtOpen).toBeUndefined();
    expect(s.deps.openProxy).toHaveBeenCalledWith({
      sessionId: 's1',
      cwd: '/r',
      resume: false,
      harness: 'claude',
      cliPath: '/h/.local/bin/claude',
    });
    expect(s.last().notice).toBeUndefined();
    expect(s.last().snap).not.toBeNull();
    c.dispose();
  });

  it('a failed install shows the reason as the error', async () => {
    const h = fakeHandle(async () => snap());
    const s = setup(h, {
      cliPath: vi.fn(
        async (_h: string, _cwd: string, onInstalling: () => void) => {
          onInstalling();
          return {
            path: null,
            failure: 'Ugly Studio could not install Claude Code: x.',
          };
        },
      ),
    });
    const c = createSessionController(
      { sessionId: 's1', cwd: '/r', resume: false },
      s.deps,
      (v) => s.views.push(v),
    );
    c.start();
    await flush();
    expect(s.last().error).toBe(
      'Ugly Studio could not install Claude Code: x.',
    );
    expect(s.last().notice).toBeUndefined();
    expect(s.deps.openProxy).not.toHaveBeenCalled();
  });
});

describe('createSessionController with Codex', () => {
  it('asks for the codex CLI and opens a codex proxy', async () => {
    const h = fakeHandle(async () => snap({ harness: 'codex' }));
    const s = setup(h, {
      cliPath: vi.fn(async () => ({ path: '/opt/codex' })),
    });
    const c = createSessionController(
      { sessionId: 'p1', cwd: '/r', resume: false, harness: 'codex' },
      s.deps,
      (v) => s.views.push(v),
    );
    c.start();
    await flush();
    expect(s.deps.cliPath).toHaveBeenCalledWith(
      'codex',
      '/r',
      expect.any(Function),
    );
    expect(s.deps.openProxy).toHaveBeenCalledWith({
      sessionId: 'p1',
      cwd: '/r',
      resume: false,
      harness: 'codex',
      cliPath: '/opt/codex',
    });
    c.dispose();
  });

  it('says Codex while installing and when it is not found', async () => {
    const h = fakeHandle(async () => snap());
    const s = setup(h, {
      cliPath: vi.fn(
        async (_h: string, _cwd: string, onInstalling: () => void) => {
          onInstalling();
          return { path: null };
        },
      ),
    });
    const c = createSessionController(
      { sessionId: 'p1', cwd: '/r', resume: false, harness: 'codex' },
      s.deps,
      (v) => s.views.push(v),
    );
    c.start();
    await flush();
    expect(s.views.some((v) => v.notice === CODEX_INSTALLING)).toBe(true);
    expect(s.last().error).toBe(CODEX_NOT_FOUND);
    c.dispose();
  });

  it('adopt moves the live view to another listener without reopening', async () => {
    const h = fakeHandle(async () => snap({ sessionId: 'thr1' }));
    const s = setup(h);
    const c = createSessionController(
      { sessionId: 'p1', cwd: '/r', resume: false, harness: 'codex' },
      s.deps,
      (v) => s.views.push(v),
    );
    c.start();
    await flush();
    const before = s.views.length;
    const moved: SessionView[] = [];
    const now = c.adopt((v) => moved.push(v));
    expect(now.snap?.sessionId).toBe('thr1');
    expect(now.handle).toBe(h.handle);
    h.emit({ type: 'state', state: 'running' });
    expect(moved.at(-1)?.snap?.state).toBe('running');
    expect(s.views.length).toBe(before);
    expect(s.deps.openProxy).toHaveBeenCalledTimes(1);
    c.dispose();
  });
});

describe('prefillComposer', () => {
  it('sets the composer text for that session only', () => {
    const a = vi.fn();
    const b = vi.fn();
    const ua = subscribePrefill('s1', a);
    const ub = subscribePrefill('s2', b);
    prefillComposer('s1', 'I reverted turn 2.');
    expect(a).toHaveBeenCalledWith('I reverted turn 2.', 'replace');
    expect(b).not.toHaveBeenCalled();
    ua();
    prefillComposer('s1', 'again');
    expect(a).toHaveBeenCalledTimes(1);
    ub();
  });
});

describe('appendComposer', () => {
  it('append adds after a blank line', () => {
    const cb = vi.fn();
    const u = subscribePrefill('s1', cb);
    appendComposer('s1', 'more');
    expect(cb).toHaveBeenCalledWith('more', 'append');
    u();
    expect(joinAppend('half written', 'more')).toBe('half written\n\nmore');
    expect(joinAppend('half written\n\n', 'more')).toBe('half written\n\nmore');
  });

  it('append into an empty composer', () => {
    expect(joinAppend('', 'more')).toBe('more');
  });

  it('replace still replaces', () => {
    const cb = vi.fn();
    const u = subscribePrefill('s1', cb);
    prefillComposer('s1', 'new');
    expect(cb).toHaveBeenCalledWith('new', 'replace');
    u();
  });
});

describe('drafts', () => {
  it('stashDraft then takeDraft returns it once', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    stashDraft('s9', 'hello');
    expect(store.has('ugly-code:draft:s9')).toBe(true);
    expect(takeDraft('s9')).toBe('hello');
    expect(takeDraft('s9')).toBeNull();
    vi.unstubAllGlobals();
  });
});

it('preserves history on a broken heartbeat and reattaches without sending again', async () => {
  const h = fakeHandle(async () => snap({ turn: 1 }));
  const s = setup(h);
  const c = createSessionController(
    { sessionId: 's1', cwd: '/r', resume: true },
    s.deps,
    (v) => s.views.push(v),
  );
  c.start();
  await flush();
  vi.mocked(h.handle.ping).mockRejectedValueOnce(new Error('offline'));
  vi.mocked(h.handle.attach)
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(snap({ turn: 2 }));
  await vi.advanceTimersByTimeAsync(15000);
  expect(s.last().error).toContain('Connection lost');
  expect(s.last().snap?.turn).toBe(1);
  await vi.advanceTimersByTimeAsync(15000);
  expect(s.last().snap?.turn).toBe(2);
  expect(s.last().error).toBeUndefined();
  expect(h.handle.send).not.toHaveBeenCalled();
  c.dispose();
});

it('offers retry for a hung native open and ignores the late result after disposal', async () => {
  const h = fakeHandle(async () => snap());
  let finish!: (h: ProxyHandle) => void;
  const s = setup(h, {
    openProxy: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  const c = createSessionController(
    { sessionId: 's1', cwd: '/r', resume: true },
    s.deps,
    (v) => s.views.push(v),
  );
  c.start();
  await vi.advanceTimersByTimeAsync(20000);
  expect(s.last().error).toContain('too long');
  c.dispose();
  finish(h.handle);
  await flush();
  expect(h.handle.attach).not.toHaveBeenCalled();
});

it('waits for slow history without reporting an agent failure', async () => {
  let finish!: (value: ReturnType<typeof snap>) => void;
  const h = fakeHandle(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const s = setup(h);
  const c = createSessionController(
    { sessionId: 's1', cwd: '/r', resume: true },
    s.deps,
    (v) => s.views.push(v),
  );
  c.start();
  await vi.advanceTimersByTimeAsync(21000);
  expect(s.last().notice).toContain('history');
  expect(s.last().error).toBeUndefined();
  finish(snap());
  await flush();
  expect(s.last().snap).not.toBeNull();
  c.dispose();
});

it('checks a running phone turn early when the last event goes missing', async () => {
  const h = fakeHandle(async () =>
    snap({ state: 'running', cursor: { run: 'r', seq: 1 } }),
  );
  Object.assign(h.handle, { id: 'remote:computer:s1' });
  const s = setup(h, {
    looking: { now: () => true, subscribe: () => () => {} },
  });
  const c = createSessionController(
    { sessionId: 's1', cwd: '/r', resume: true },
    s.deps,
    (v) => s.views.push(v),
  );
  c.start();
  await flush();
  vi.mocked(h.handle.ping).mockResolvedValueOnce({ run: 'r', seq: 2 });
  vi.mocked(h.handle.attach).mockResolvedValueOnce(
    snap({ state: 'idle', cursor: { run: 'r', seq: 2 } }),
  );
  await vi.advanceTimersByTimeAsync(3000);
  expect(s.last().snap?.state).toBe('idle');
  expect(h.handle.send).not.toHaveBeenCalled();
  c.dispose();
});

it('recovers a legacy Codex root transcript on a phone without stopping a real child', async () => {
  const root = {
    kind: 'subagent' as const,
    id: 'call:s1',
    agentId: 's1',
    turn: 1,
    description: '/root',
    prompt: '',
    background: true,
    status: 'running' as const,
    toolUses: 0,
  };
  const child = {
    ...root,
    id: 'spawn:child',
    agentId: 'child',
    description: '/root/review',
  };
  const h = fakeHandle(async () =>
    snap({
      harness: 'codex',
      turn: 1,
      items: [child, { kind: 'turnEnd', turn: 1, id: 'end', paths: [] }],
      nestedAgents: [root],
    }),
  );
  h.handle.id = 'remote:mac:s1';
  vi.mocked(h.handle.subagent).mockResolvedValue([
    { kind: 'assistant', id: 'reply', text: 'Finished', turn: 1 },
  ]);
  const s = setup(h);
  const c = createSessionController(
    { sessionId: 's1', cwd: '/r', resume: true, harness: 'codex' },
    s.deps,
    (v) => s.views.push(v),
  );
  c.start();
  await flush();
  expect(h.handle.subagent).toHaveBeenCalledWith(root.id);
  expect(s.last().snap?.nestedAgents).toEqual([]);
  expect(s.last().snap?.items.map((i) => i.id)).toEqual([
    child.id,
    'reply',
    'end',
  ]);
  expect(h.handle.stopSubagent).not.toHaveBeenCalled();
  expect(h.handle.interrupt).not.toHaveBeenCalled();
  c.dispose();
});

it('excludes a legacy self-reference from status without dropping real children', () => {
  const row = { id: 'spawn:child', description: 'helper', status: 'running' };
  const status = StatusSchema.parse({
    sessionId: 's1',
    state: 'idle',
    pending: 0,
    agents: 2,
    agentRows: [row, { ...row, id: 'call:s1', description: '/root' }],
  });
  expect(status).toMatchObject({
    agentRows: [row],
    agents: 1,
    agentNames: ['helper'],
  });
});

it('fills a broken Codex child read from disk without replacing the live turn or duplicating the prompt', async () => {
  const live = snap({
    harness: 'codex',
    turn: 2,
    queued: ['next'],
    items: [
      { kind: 'user', turn: 2, id: 'live', text: 'hello' },
      { kind: 'turnEnd', turn: 2, id: 'end', paths: [] },
    ],
    nestedAgents: [
      {
        kind: 'subagent',
        turn: 2,
        id: 'call:s1',
        agentId: 's1',
        status: 'running',
        description: '/root',
        prompt: '',
        background: true,
        toolUses: 0,
      },
    ],
  });
  const h = fakeHandle(async () => live);
  h.handle.id = 'remote:mac:s1';
  vi.mocked(h.handle.subagent).mockRejectedValue(new Error('Page expired'));
  h.handle.savedTranscript = async () =>
    snap({
      harness: 'codex',
      turn: 2,
      items: [
        { kind: 'assistant', turn: 1, id: 'old', text: 'earlier' },
        { kind: 'user', turn: 2, id: 'disk', text: 'hello' },
        { kind: 'assistant', turn: 2, id: 'answer', text: 'world' },
      ],
    });
  const s = setup(h);
  const c = createSessionController(
    { sessionId: 's1', cwd: '/r', resume: true, harness: 'codex' },
    s.deps,
    (v) => s.views.push(v),
  );
  c.start();
  await flush();
  expect(s.last().snap?.items.map((i) => i.id)).toEqual([
    'live',
    'answer',
    'end',
  ]);
  expect(s.last().snap?.queued).toEqual(['next']);
  c.dispose();
});
