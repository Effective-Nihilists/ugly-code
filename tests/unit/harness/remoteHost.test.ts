import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRemoteHost,
  HEARTBEAT_MS,
  LEASE_MS,
  type HostShelf,
  type HostTasks,
  type HostWorkspace,
} from '../../../client/harness/remote/remoteHost';
import type { LinkTransport } from '../../../client/harness/remote/relayLink';
import {
  timeZone,
  unknownHealth,
} from '../../../client/harness/remote/machineChecks';
import { aiCommentsMessage } from '../../../shared/harness/aiCommentsMessage';
import {
  jsonBytes,
  MAX_FRAME_BYTES,
  type ComputerHealth,
  type RelayFrame,
} from '../../../shared/harness/remote';
import type { ProxyEvent, ProxySnapshot } from '../../../shared/harness/types';

const ME = 'mbp-abcd1234';

const HEALTH: ComputerHealth = {
  checks: {
    loginItem: 'ok',
    background: 'ok',
    noSleep: 'ok',
    autoRestart: 'ok',
    wakeOnNetwork: 'ok',
    autoLogin: 'off',
    fileVault: 'off',
  },
  claude: 'signed_in',
  tz: 'Europe/London',
  studio: '0.1.233',
};

function snap(over: Partial<ProxySnapshot> = {}): ProxySnapshot {
  return {
    sessionId: 's1',
    cwd: '/w',
    harness: 'claude',
    state: 'needs_you',
    items: [],
    pending: [
      {
        id: 'ap1',
        toolName: 'Bash',
        input: { command: 'ls' },
        askedAt: 1,
        canAlwaysAllow: false,
      },
    ],
    streamingText: '',
    usage: {},
    slashCommands: [],
    model: '',
    turn: 1,
    queued: [],
    ...over,
  };
}

function setup(
  opts: {
    onNewClient?: (requested: string) => Promise<boolean>;
    live?: string[];
    status?: unknown;
    rows?: (include?: string) => Promise<unknown[]>;
    attach?: () => ProxySnapshot;
    workspace?: Partial<HostWorkspace>;
    /** Real paths for containment checks (identity when absent). */
    links?: Record<string, string>;
    health?: () => Promise<ComputerHealth>;
    harnessOf?: (sessionId: string) => 'claude' | 'codex' | undefined;
    forkIds?: () => Promise<Set<string>>;
    seenTimes?: () => Promise<Record<string, number>>;
    shelf?: HostShelf;
  } = {},
) {
  let clock = 1_000_000;
  const frameCbs: ((f: RelayFrame) => void)[] = [];
  const openCbs: (() => void)[] = [];
  const posts: { name: string; input: Record<string, unknown> }[] = [];
  const link: LinkTransport = {
    post: vi.fn(async (name: string, input: unknown) => {
      posts.push({ name, input: input as Record<string, unknown> });
      return {};
    }),
    onFrame: (cb) => {
      frameCbs.push(cb);
      return () => undefined;
    },
    onOpen: (cb) => {
      openCbs.push(cb);
      return () => undefined;
    },
    state: () => 'open',
  };
  const listeners = new Map<string, (e: ProxyEvent) => void>();
  const unlisten = vi.fn();
  const calls: { sessionId: string; method: string; payload?: unknown }[] = [];
  const tasks: HostTasks = {
    liveSessions: vi.fn(async () => opts.live ?? ['s1']),
    call: vi.fn(
      async (sessionId: string, method: string, payload?: unknown) => {
        calls.push({ sessionId, method, payload });
        if (method === 'attach') return opts.attach ? opts.attach() : snap();
        if (method === 'status')
          return opts.status ?? { state: 'idle', pending: 0 };
        if (method === 'answer') return { ok: true };
        if (method === 'send') return { ok: true, queued: false };
        return { ok: true };
      },
    ),
    listen: vi.fn((sessionId: string, cb: (e: ProxyEvent) => void) => {
      listeners.set(sessionId, cb);
      return unlisten;
    }),
    start: vi.fn(async () => undefined),
    ...(opts.harnessOf ? { harnessOf: opts.harnessOf } : {}),
  };
  const workspace: HostWorkspace = {
    attachDesktopFile: vi.fn(async () => ({
      id: 'file',
      name: 'notes.txt',
      size: 3,
    })),
    sessionCwd: vi.fn(async (id: string) => (id === 's1' ? '/w' : null)),
    sessionRunning: vi.fn(async () => false),
    folders: {
      pickerStart: vi.fn(async () => ({ home: '/Users/me', start: '/w' })),
      listDir: vi.fn(async (path: string) => ({
        path: path.replace(/\/+$/, ''),
        parent: '/',
        isRepo: true,
        entries: [],
      })),
      findRepos: vi.fn(async () => ({
        repos: [],
        scannedAt: 1,
        refreshing: false,
      })),
    },
    newSession: vi.fn(async () => ({ sessionId: 'new-0001' })),
    turns: vi.fn(async () => [1, 2]),
    diff: vi.fn(async () => ({
      diff: 'diff --git a/x b/x\n',
      truncated: false,
    })),
    commits: vi.fn(async () => []),
    repos: vi.fn(async () => ({ kind: 'single' as const, root: '/w' })),
    commit: vi.fn(async () => ({ ok: true, out: 'done' })),
    tree: vi.fn(async () => [{ name: 'a.ts', path: '/w/a.ts', isDir: false }]),
    readFile: vi.fn(async () => ({
      kind: 'text' as const,
      text: 'a',
      mtime: 1,
      editable: true,
    })),
    ai: {
      agentPaths: vi.fn(async () => [] as string[]),
      scan: vi.fn(async () => ({
        comments: [],
        truncated: false,
        timedOut: false,
        scannedAt: 1,
        errors: [],
      })),
      insert: vi.fn(async () => ({ ok: true as const, line: 3 })),
      edit: vi.fn(async () => ({ ok: true as const, line: 3 })),
      remove: vi.fn(async () => ({ ok: true as const, line: 3 })),
    },
    ...opts.workspace,
  };
  const links = opts.links ?? {};
  const host = createRemoteHost({
    ...(opts.onNewClient ? { onNewClient: opts.onNewClient } : {}),
    link,
    computer: () => ({ id: ME, name: 'Work Mac' }),
    tasks,
    workspace,
    realpath: async (p: string) => links[p] ?? p,
    listRows: async (include) =>
      (opts.rows
        ? await opts.rows(include)
        : [
            {
              sessionId: 's1',
              title: 'Fix leads',
              repo: 'overhaul',
              lastActive: 1,
              status: 'needs_you',
              pending: 1,
            },
          ]) as never,
    run: 'run-0001',
    health: opts.health ?? (async () => HEALTH),
    ...(opts.forkIds ? { forkIds: opts.forkIds } : {}),
    ...(opts.seenTimes ? { seenTimes: opts.seenTimes } : {}),
    ...(opts.shelf ? { shelf: opts.shelf } : {}),
    now: () => clock,
    log: () => undefined,
  });
  const call = async (over: Partial<Extract<RelayFrame, { kind: 'call' }>>) => {
    for (const cb of frameCbs)
      cb({
        r: 'ugly-code/1',
        kind: 'call',
        computerId: ME,
        callId: 'call-1234-abcd',
        viewerId: 'view-1234-abcd',
        method: 'list',
        ...over,
      });
    await vi.advanceTimersByTimeAsync(0);
  };
  const replies = () =>
    posts.filter((p) => p.name === 'remoteReply').map((p) => p.input);
  const events = () =>
    posts.filter((p) => p.name === 'remoteEvent').map((p) => p.input);
  return {
    host,
    link,
    tasks,
    workspace,
    calls,
    posts,
    call,
    replies,
    events,
    listeners,
    unlisten,
    openCbs,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('remote host (computer link)', () => {
  it('registers the computer when the link opens', async () => {
    const h = setup();
    h.openCbs.forEach((cb) => cb());
    await vi.advanceTimersByTimeAsync(0);
    expect(h.posts[0]).toEqual({
      name: 'remoteRegisterComputer',
      input: { computerId: ME, name: 'Work Mac' },
    });
  });

  it('ignores calls for another computer', async () => {
    const h = setup();
    await h.call({ computerId: 'other-12345678' });
    expect(h.posts).toEqual([]);
  });

  it('ignores calls addressed to a different desktop link', async () => {
    const h = setup();
    await h.call({
      method: 'send',
      targetRun: 'run-0002',
      sessionId: 's1',
      payload: { text: 'hi' },
    });
    expect(h.calls).toEqual([]);
    expect(h.replies()).toEqual([]);
  });

  it('list replies with this computer and its sessions', async () => {
    const h = setup();
    await h.call({ method: 'list' });
    expect(h.replies()).toEqual([
      {
        computerId: ME,
        callId: 'call-1234-abcd',
        viewerId: 'view-1234-abcd',
        ok: true,
        result: {
          computer: { id: ME, name: 'Work Mac' },
          sessions: [expect.objectContaining({ sessionId: 's1' }) as unknown],
        },
      },
    ]);
  });

  it('attach replies with the snapshot and opens a lease; no events flow before it', async () => {
    const h = setup();
    expect(h.tasks.listen).not.toHaveBeenCalled();
    await h.call({ method: 'attach', sessionId: 's1' });
    expect(h.replies()[0]).toMatchObject({
      ok: true,
      result: {
        seq: 0,
        run: 'run-0001',
        trimmed: false,
        snap: { sessionId: 's1', pending: [{ id: 'ap1' }] },
      },
    });
    h.listeners.get('s1')?.({ type: 'state', state: 'running' });
    h.listeners.get('s1')?.({ type: 'pending', pending: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.events()).toEqual([
      {
        computerId: ME,
        sessionId: 's1',
        run: 'run-0001',
        seq: 1,
        event: { type: 'state', state: 'running' },
      },
      {
        computerId: ME,
        sessionId: 's1',
        run: 'run-0001',
        seq: 2,
        event: { type: 'pending', pending: [] },
      },
    ]);
  });

  it('shares the desktop queue on phone attach and subsequent changes', async () => {
    const h = setup({ attach: () => snap({ queued: ['one'] }) });
    await h.call({ method: 'attach', sessionId: 's1' });
    expect(h.replies()[0]).toMatchObject({
      result: { snap: { queued: ['one'] } },
    });
    h.listeners.get('s1')?.({ type: 'queued', queued: ['one', 'two'] });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.events()[0]).toMatchObject({
      event: { type: 'queued', queued: ['one', 'two'] },
    });
  });

  it('preserves queue revision and stale-edit guards on mobile', async () => {
    const h = setup();
    const edit = {
      method: 'editQueue' as const,
      sessionId: 's1',
      payload: {
        expected: ['first', 'second'],
        index: 1,
        change: { move: 'up' },
      },
    };
    const steer = {
      method: 'steerQueued' as const,
      sessionId: 's1',
      payload: { index: 0, token: 'active/2' },
    };
    await h.call(edit);
    await h.call(steer);
    await h.call({ ...steer, payload: { index: 0 } });
    expect(h.replies().at(-1)).toMatchObject({ ok: false });
    expect(h.calls).toEqual([edit, steer]);
  });

  it('stops only the requested live subagent and rejects empty ids', async () => {
    const h = setup();
    await h.call({
      method: 'stopSubagent' as const,
      sessionId: 's1',
      payload: { toolUseId: '' },
    });
    expect(h.replies().at(-1)).toMatchObject({ ok: false });
    const request = {
      method: 'stopSubagent' as const,
      sessionId: 's1',
      payload: { toolUseId: 'reviewer' },
    };
    await h.call(request);
    expect(h.calls).toEqual([request]);
  });

  it('reads saved subagent messages without starting a proxy', async () => {
    const agentHistory = vi.fn(async () => ({ items: [], more: false }));
    const h = setup({ live: [], workspace: { agentHistory } });
    await h.call({
      method: 'agentHistory',
      sessionId: 's1',
      payload: { before: 'reviewer', agent: 'thread' },
    });
    expect(agentHistory).toHaveBeenCalledWith('s1', 'reviewer', 'thread');
    expect(h.replies().at(-1)).toMatchObject({
      ok: true,
      result: { done: true, text: JSON.stringify({ items: [], more: false }) },
    });
    expect(h.calls).toEqual([]);
  });

  it('forwards a queue recovery cursor so a stale phone cannot interrupt a newer turn', async () => {
    const h = setup();
    const payload = { run: 'task-a', seq: 7 };
    await h.call({ method: 'interrupt', sessionId: 's1', payload });
    expect(h.calls).toEqual([
      { method: 'interrupt', sessionId: 's1', payload },
    ]);
  });

  it('keeps events that cross the snapshot reply visible to the phone', async () => {
    const h = setup();
    vi.mocked(h.tasks.call).mockImplementationOnce(async () => {
      h.listeners.get('s1')!({
        type: 'state',
        state: 'idle',
        cursor: { run: 'task-a', seq: 8 },
      });
      return snap({ cursor: { run: 'task-a', seq: 7 } });
    });
    await h.call({ method: 'attach', sessionId: 's1' });
    expect(h.replies()[0]).toMatchObject({
      result: { seq: 0, snap: { cursor: { seq: 7 } } },
    });
    expect(h.events()[0]).toMatchObject({
      seq: 1,
      event: { cursor: { seq: 8 } },
    });
    await h.call({
      method: 'ping',
      sessionId: 's1',
      payload: { visible: true },
    });
    expect(h.replies()[1]).toMatchObject({
      result: { seq: 1, host: { observed: { seq: 8 }, posted: 1, failed: 0 } },
    });
  });

  it('renews a silent task listener and reports the task position even if the relay lost nothing', async () => {
    const cursor = { run: 'task-a', seq: 5 };
    const h = setup({
      attach: () => ({ ...snap(), cursor: { ...cursor, seq: 1 } }),
    });
    await h.call({ method: 'attach', sessionId: 's1' });
    vi.mocked(h.tasks.call).mockResolvedValueOnce({ ok: true, cursor });
    await h.call({
      method: 'ping',
      sessionId: 's1',
      payload: { visible: true },
    });
    expect(h.tasks.listen).toHaveBeenCalledTimes(2);
    expect(h.replies()[1]).toMatchObject({
      ok: true,
      result: { cursor, seq: 0, host: { observed: { seq: 1 }, renewals: 1 } },
    });
  });

  it('permits settings reads only and omits local controls, paths and authorization URLs', async () => {
    const h = setup();
    const payload = { section: 'mcp' };
    await h.call({
      method: 'settingsRead',
      sessionId: 's1',
      payload: { ...payload, action: { kind: 'remove', id: 'notes' } },
    });
    expect(h.replies()[0].ok).toBe(false);
    expect(h.calls).toEqual([]);
    vi.mocked(h.tasks.call).mockResolvedValueOnce([
      {
        name: 'notes',
        detail: 'Personal',
        enabled: true,
        path: '/secret',
        authorizationUrl: 'https://secret',
        editable: true,
      },
    ]);
    await h.call({ method: 'settingsRead', sessionId: 's1', payload });
    expect(h.tasks.call).toHaveBeenCalledWith('s1', 'agentSettings', payload);
    expect(h.replies()[1].ok).toBe(true);
    expect(JSON.stringify(h.replies()[1])).toContain('Enabled');
    expect(JSON.stringify(h.replies()[1])).not.toMatch(/secret|editable/);
  });

  it('send, answer, interrupt and ping go to the session’s proxy task', async () => {
    const h = setup();
    await h.call({ method: 'send', sessionId: 's1', payload: { text: 'hi' } });
    await h.call({
      method: 'answer',
      sessionId: 's1',
      payload: { approvalId: 'ap1', decision: { behavior: 'allow' } },
    });
    await h.call({ method: 'interrupt', sessionId: 's1' });
    await h.call({
      method: 'ping',
      sessionId: 's1',
      payload: { visible: true },
    });
    expect(h.calls).toEqual([
      {
        sessionId: 's1',
        method: 'send',
        payload: { text: 'hi', callId: 'call-1234-abcd' },
      },
      {
        sessionId: 's1',
        method: 'answer',
        payload: {
          phone: true,
          approvalId: 'ap1',
          decision: { behavior: 'allow' },
        },
      },
      { sessionId: 's1', method: 'interrupt', payload: undefined },
      {
        sessionId: 's1',
        method: 'ping',
        payload: { viewerId: 'view-1234-abcd', visible: true, remote: true },
      },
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
    expect(g.replies()[0]).toMatchObject({
      ok: false,
      error: 'Bad send request',
    });
    expect(g.calls).toEqual([]);
  });

  it('coalesces streaming text to at most two frames a second', async () => {
    const h = setup();
    await h.call({ method: 'attach', sessionId: 's1' });
    const emit = h.listeners.get('s1')!;
    for (let i = 1; i <= 20; i++)
      emit({ type: 'streaming', text: 'x'.repeat(i) });
    await vi.advanceTimersByTimeAsync(0);
    expect(
      h.events().map((e) => (e.event as { text: string }).text.length),
    ).toEqual([1]);
    await vi.advanceTimersByTimeAsync(250);
    expect(h.events()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(250);
    expect(
      h.events().map((e) => (e.event as { text: string }).text.length),
    ).toEqual([1, 20]);
    emit({ type: 'streaming', text: 'y' });
    emit({ type: 'items', items: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(
      h
        .events()
        .slice(2)
        .map((e) => e.event),
    ).toEqual([
      { type: 'streaming', text: 'y' },
      { type: 'items', items: [] },
    ]);
  });

  it('a lease ends when the phone stops pinging', async () => {
    const h = setup();
    await h.call({ method: 'attach', sessionId: 's1' });
    h.advance(LEASE_MS + 1);
    await h.host.tick();
    expect(h.unlisten).toHaveBeenCalled();
    expect(h.host.status().watching).toBe(0);
    await h.call({
      method: 'ping',
      sessionId: 's1',
      payload: { visible: true },
    });
    expect(h.replies().at(-1)).toMatchObject({
      result: { ok: true, seq: 1, run: 'run-0001' },
    });
  });

  it('pushes once when a session has waited with nobody looking', async () => {
    const h = setup({
      status: {
        state: 'needs_you',
        pending: 1,
        needsYouSince: 1_000_000,
        lookingNow: false,
      },
    });
    await h.host.tick();
    expect(h.posts.filter((p) => p.name === 'remoteNotify')).toEqual([]);
    h.advance(15_000);
    await h.host.tick();
    h.advance(15_000);
    await h.host.tick();
    expect(h.posts.filter((p) => p.name === 'remoteNotify')).toEqual([
      {
        name: 'remoteNotify',
        input: { computerId: ME, sessionId: 's1', sessionTitle: 'Fix leads' },
      },
    ]);
  });

  it('pushes for a Codex session waiting on an approval with no viewer, naming Codex', async () => {
    const thread = '019b3f2e-codex-thread';
    const h = setup({
      live: [thread],
      harnessOf: (id) => (id === thread ? 'codex' : undefined),
      status: {
        state: 'needs_you',
        pending: 1,
        needsYouSince: 1_000_000,
        lookingNow: false,
        remoteViewers: 0,
        sessionId: thread,
      },
    });
    await h.host.tick();
    h.advance(15_000);
    await h.host.tick();
    expect(h.posts.filter((p) => p.name === 'remoteNotify')).toEqual([
      {
        name: 'remoteNotify',
        input: { computerId: ME, sessionId: thread, harness: 'codex' },
      },
    ]);
    expect(h.calls.filter((c) => c.method === 'status')[0]?.sessionId).toBe(
      thread,
    );
  });

  it('pushes once when a fork finishes with nobody looking, as fork_done', async () => {
    const h = setup({
      forkIds: async () => new Set(['s1']),
      status: { state: 'idle', pending: 0, lastTurnEndedAt: 1_000_000 },
    });
    await h.host.tick();
    expect(h.posts.filter((p) => p.name === 'remoteNotify')).toEqual([]);
    h.advance(15_000);
    await h.host.tick();
    h.advance(120_000);
    await h.host.tick();
    expect(h.posts.filter((p) => p.name === 'remoteNotify')).toEqual([
      {
        name: 'remoteNotify',
        input: {
          computerId: ME,
          sessionId: 's1',
          sessionTitle: 'Fix leads',
          kind: 'fork_done',
        },
      },
    ]);
  });

  it('a Codex fork is matched by its thread id and named Codex', async () => {
    const h = setup({
      live: ['task-7'],
      harnessOf: (id) => (id === 'task-7' ? 'codex' : undefined),
      forkIds: async () => new Set(['thread-7']),
      status: {
        state: 'idle',
        pending: 0,
        lastTurnEndedAt: 1_000_000,
        sessionId: 'thread-7',
      },
    });
    await h.host.tick();
    h.advance(15_000);
    await h.host.tick();
    expect(h.posts.filter((p) => p.name === 'remoteNotify')).toEqual([
      {
        name: 'remoteNotify',
        input: {
          computerId: ME,
          sessionId: 'task-7',
          kind: 'fork_done',
          harness: 'codex',
        },
      },
    ]);
  });

  it('a fork with sub-agents still running has not finished', async () => {
    const h = setup({
      forkIds: async () => new Set(['s1']),
      status: {
        state: 'idle',
        pending: 0,
        agents: 1,
        lastTurnEndedAt: 1_000_000,
      },
    });
    await h.host.tick();
    h.advance(30_000);
    await h.host.tick();
    expect(h.posts.filter((p) => p.name === 'remoteNotify')).toEqual([]);
  });

  it('a fork watched on compare does not push; one seen before the end does', async () => {
    for (const [at, pushes] of [
      [1_004_000, 0],
      [999_000, 1],
    ] as const) {
      const h = setup({
        live: ['task-7'],
        forkIds: async () => new Set(['thread-7']),
        seenTimes: async () => ({ 'thread-7': at }),
        status: {
          state: 'idle',
          pending: 0,
          lastTurnEndedAt: 1_000_000,
          sessionId: 'thread-7',
        },
      });
      await h.host.tick();
      h.advance(15_000);
      await h.host.tick();
      expect(h.posts.filter((p) => p.name === 'remoteNotify')).toHaveLength(
        pushes,
      );
    }
  });

  it('unreadable seen times hold a fork push back until they can be read', async () => {
    let ok = false;
    const h = setup({
      forkIds: async () => new Set(['s1']),
      seenTimes: async () => {
        if (!ok) throw new Error('EIO');
        return {};
      },
      status: { state: 'idle', pending: 0, lastTurnEndedAt: 1_000_000 },
    });
    await h.host.tick();
    h.advance(15_000);
    await h.host.tick();
    expect(h.posts.filter((p) => p.name === 'remoteNotify')).toEqual([]);
    ok = true;
    h.advance(5_000);
    await h.host.tick();
    expect(h.posts.filter((p) => p.name === 'remoteNotify')).toHaveLength(1);
  });

  it('a regular session pushes once for an unseen completed turn', async () => {
    const h = setup({
      forkIds: async () => new Set(['other']),
      status: { state: 'idle', pending: 0, lastTurnEndedAt: 1_000_000 },
    });
    await h.host.tick();
    h.advance(30_000);
    await h.host.tick();
    await h.host.tick();
    expect(h.posts.filter((p) => p.name === 'remoteNotify')).toEqual([
      {
        name: 'remoteNotify',
        input: {
          computerId: ME,
          sessionId: 's1',
          sessionTitle: 'Fix leads',
          kind: 'turn_done',
        },
      },
    ]);
  });

  it('does not push for an open session, a seen turn or a working subagent', async () => {
    for (const extra of [
      { lookingNow: true },
      { lastVisibleAt: 1_000_001 },
      { agents: 1 },
    ]) {
      const h = setup({
        status: {
          state: 'idle',
          pending: 0,
          lastTurnEndedAt: 1_000_000,
          ...extra,
        },
      });
      h.advance(30_000);
      await h.host.tick();
      expect(h.posts.filter((p) => p.name === 'remoteNotify')).toEqual([]);
    }
  });

  it('start resumes a session that is not running and replies', async () => {
    const h = setup();
    await h.call({ method: 'start', payload: { sessionId: 's9' } });
    expect(h.tasks.start).toHaveBeenCalledWith('s9');
    expect(h.replies()[0]).toMatchObject({ ok: true });
  });
});

describe('remote host: runs and size', () => {
  it('a 120 KB Write approval reaches the phone trimmed, in the snapshot and in events', async () => {
    const big = 'z'.repeat(120 * 1024);
    const pending = [
      {
        id: 'w1',
        toolName: 'Write',
        input: { file_path: '/w/big.ts', content: big },
        askedAt: 1,
        canAlwaysAllow: false,
      },
    ];
    const h = setup({ attach: () => snap({ pending }) });
    await h.call({ method: 'attach', sessionId: 's1' });
    const r = h.replies()[0];
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r).length).toBeLessThan(20_000);
    expect(r).toMatchObject({
      result: {
        trimmed: true,
        snap: { pending: [{ id: 'w1', input: { file_path: '/w/big.ts' } }] },
      },
    });
    h.listeners.get('s1')?.({ type: 'pending', pending });
    h.listeners.get('s1')?.({
      type: 'items',
      items: [
        {
          kind: 'tool',
          id: 'w1',
          turn: 1,
          name: 'Write',
          input: { file_path: '/w/big.ts', content: big },
          status: 'running',
          paths: [],
        },
      ],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.events()).toHaveLength(2);
    for (const e of h.events())
      expect(JSON.stringify(e).length).toBeLessThan(10_000);
    const request = { approvalId: 'w1', askedAt: 1 };
    await h.call({
      method: 'approvalChunk',
      sessionId: 's1',
      payload: request,
    });
    expect(h.calls.at(-1)).toEqual({
      method: 'approvalChunk',
      sessionId: 's1',
      payload: request,
    });
    // Forward the receipt and decision, never replacement tool input.
    const reviewToken = '4493927a-178d-4b43-939f-2ee9ca677dda';
    await h.call({
      method: 'answer',
      sessionId: 's1',
      payload: {
        approvalId: 'w1',
        reviewToken,
        decision: { behavior: 'allow' },
      },
    });
    expect(h.calls.at(-1)).toEqual({
      sessionId: 's1',
      method: 'answer',
      payload: {
        phone: true,
        approvalId: 'w1',
        reviewToken,
        decision: { behavior: 'allow' },
      },
    });
  });

  it('a reply still too large to relay is refused with a message, not dropped', async () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({
      sessionId: `s${i}`,
      title: 't'.repeat(2000),
      repo: 'r',
      lastActive: 1,
      status: 'idle',
      pending: 0,
    }));
    const h = setup({ rows: async () => rows });
    await h.call({ method: 'list' });
    expect(h.replies()).toHaveLength(1);
    expect(h.replies()[0]).toMatchObject({
      ok: false,
      error: expect.stringMatching(/too large/) as unknown,
    });
  });
});

describe('remote host: no "always allow" from a phone', () => {
  it('a phone answer is a one-time allow, and the phone is never offered "always"', async () => {
    const pending = [
      {
        id: 'ap1',
        toolName: 'Bash',
        input: { command: 'ls' },
        askedAt: 1,
        canAlwaysAllow: true,
      },
    ];
    const h = setup({ attach: () => snap({ pending }) });
    await h.call({ method: 'attach', sessionId: 's1' });
    expect(h.replies()[0]).toMatchObject({
      ok: true,
      result: { snap: { pending: [{ id: 'ap1', canAlwaysAllow: false }] } },
    });
    h.listeners.get('s1')?.({ type: 'pending', pending });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.events()[0]).toMatchObject({
      event: {
        type: 'pending',
        pending: [{ id: 'ap1', canAlwaysAllow: false }],
      },
    });
    await h.call({
      method: 'answer',
      sessionId: 's1',
      payload: {
        approvalId: 'ap1',
        decision: { behavior: 'allow', always: true },
      },
    });
    expect(h.calls.at(-1)).toEqual({
      sessionId: 's1',
      method: 'answer',
      payload: {
        phone: true,
        approvalId: 'ap1',
        decision: { behavior: 'allow' },
      },
    });
  });
});

describe('remote host: new session, Changes, Code and undo', () => {
  const lastReply = (h: ReturnType<typeof setup>) => h.replies().at(-1);

  it('folder calls and newSession; newSession refuses a path listDir rejects', async () => {
    const h = setup();
    await h.call({ method: 'pickerStart' });
    expect(lastReply(h)).toMatchObject({
      ok: true,
      result: { home: '/Users/me', start: '/w' },
    });
    await h.call({ method: 'findRepos', payload: { refresh: true } });
    expect(h.workspace.folders.findRepos).toHaveBeenCalledWith(true);
    await h.call({ method: 'listDir', payload: { path: '/w' } });
    expect(lastReply(h)).toMatchObject({ ok: true, result: { path: '/w' } });

    await h.call({ method: 'newSession', payload: { cwd: '/w/app/' } });
    expect(h.workspace.folders.listDir).toHaveBeenLastCalledWith('/w/app/');
    // The session opens in the folder listDir resolved, not the raw input.
    // No harness in the payload (an older phone): Claude.
    expect(h.workspace.newSession).toHaveBeenCalledWith('/w/app', 'claude');
    expect(lastReply(h)).toMatchObject({
      ok: true,
      result: { sessionId: 'new-0001' },
    });
    await h.call({
      method: 'newSession',
      payload: { cwd: '/w/app', harness: 'codex' },
    });
    expect(h.workspace.newSession).toHaveBeenLastCalledWith('/w/app', 'codex');

    const r = setup({
      workspace: {
        folders: {
          pickerStart: vi.fn(),
          findRepos: vi.fn(),
          listDir: vi.fn(async (p: string) => {
            throw new Error(`Folder not found: ${p}`);
          }),
        },
      },
    });
    await r.call({ method: 'newSession', payload: { cwd: '/nope' } });
    expect(lastReply(r)).toMatchObject({
      ok: false,
      error: 'Folder not found: /nope',
    });
    expect(r.workspace.newSession).not.toHaveBeenCalled();
    await r.call({ method: 'newSession', payload: {} });
    expect(lastReply(r)).toMatchObject({ ok: false });
  });

  it('rejects historical reads outside the session including a symlink escape', async () => {
    const h = setup({
      links: { '/w/linked': '/other' },
      workspace: { sessionWork: vi.fn() },
    });
    for (const cwd of ['/other', '/w/linked']) {
      await h.call({
        method: 'codeReview',
        sessionId: 's1',
        payload: { kind: 'blob', cwd, path: 'a.ts', sha: 'a'.repeat(40) },
      });
      expect(lastReply(h)).toMatchObject({ ok: false });
    }
    expect(h.workspace.sessionWork).not.toHaveBeenCalled();
    expect(h.workspace.repos).not.toHaveBeenCalled();
  });

  it('starts phone uploads only for an existing session, without a scan for every chunk', async () => {
    const uploadChunk = vi.fn(async () => ({ offset: 30720 }));
    const h = setup({ live: [], workspace: { uploadChunk } });
    const payload = { offset: 0, data: 'YWJj' };
    await h.call({ method: 'uploadChunk', sessionId: 'missing', payload });
    expect(lastReply(h)).toMatchObject({ ok: false });
    expect(uploadChunk).not.toHaveBeenCalled();
    await h.call({ method: 'uploadChunk', sessionId: 's1', payload });
    expect(uploadChunk).toHaveBeenCalledWith('s1', payload);
    expect(lastReply(h)).toMatchObject({ ok: true, result: { offset: 30720 } });
    await h.call({
      method: 'uploadChunk',
      sessionId: 's1',
      payload: { ...payload, offset: 30720 },
    });
    expect(h.workspace.sessionCwd).toHaveBeenCalledTimes(2);
  });

  it('Changes and Code work from the session cwd while the session is not running', async () => {
    const h = setup({ live: [] });
    await h.call({ method: 'turns', sessionId: 's1' });
    expect(h.workspace.turns).toHaveBeenCalledWith('/w', 's1');
    expect(lastReply(h)).toMatchObject({ ok: true, result: [1, 2] });
    await h.call({
      method: 'diff',
      sessionId: 's1',
      payload: { root: '/w', scope: { kind: 'session' } },
    });
    expect(h.workspace.diff).toHaveBeenCalledWith(
      '/w',
      's1',
      { kind: 'session' },
      '/w',
    );
    await h.call({
      method: 'commits',
      sessionId: 's1',
      payload: { root: '/w' },
    });
    expect(h.workspace.commits).toHaveBeenCalledWith('/w');
    await h.call({
      method: 'repos',
      sessionId: 's1',
      payload: { paths: ['/w/a.ts'] },
    });
    expect(h.workspace.repos).toHaveBeenLastCalledWith('/w', ['/w/a.ts'], 's1');
    await h.call({ method: 'tree', sessionId: 's1', payload: { dir: '/w' } });
    expect(h.workspace.tree).toHaveBeenCalledWith('/w');
    await h.call({
      method: 'readFile',
      sessionId: 's1',
      payload: { path: '/w/a.ts' },
    });
    expect(h.workspace.readFile).toHaveBeenCalledWith('/w/a.ts', '/w');
    expect(h.replies().every((r) => r.ok === true)).toBe(true);
    expect(h.calls).toEqual([]);
  });

  it('serves a generated image by session and leaf name without a workspace read or starting a session', async () => {
    const generatedImage = vi.fn(async () => ({ data: 'aQ==', size: 1 }));
    const h = setup({ live: [], workspace: { generatedImage } });
    const request = { method: 'generatedImage', sessionId: 's1' } as const;
    await h.call({
      ...request,
      payload: { name: '../private.png', offset: 0 },
    });
    expect(lastReply(h)).toMatchObject({ ok: false });
    await h.call({ ...request, payload: { name: 'exec-img.png', offset: 0 } });
    expect(lastReply(h)).toMatchObject({
      ok: true,
      result: { data: 'aQ==', size: 1 },
    });
    expect(generatedImage).toHaveBeenCalledTimes(1);
    expect(generatedImage).toHaveBeenCalledWith('s1', 'exec-img.png', 0);
    expect(h.tasks.start).not.toHaveBeenCalled();
    expect(h.workspace.readFile).not.toHaveBeenCalled();
  });

  it('repos drops phone paths outside the session before any git command', async () => {
    const h = setup({ links: { '/w/link': '/etc/hosts' } });
    await h.call({
      method: 'repos',
      sessionId: 's1',
      payload: {
        paths: ['/w/a.ts', '/etc', '/w/../x', '/w/link', '/w/src/b.ts'],
      },
    });
    expect(lastReply(h)).toMatchObject({ ok: true });
    expect(h.workspace.repos).toHaveBeenCalledTimes(1);
    expect(h.workspace.repos).toHaveBeenCalledWith(
      '/w',
      ['/w/a.ts', '/w/src/b.ts'],
      's1',
    );
  });

  it('a session this computer does not know is refused', async () => {
    const h = setup();
    await h.call({ method: 'turns', sessionId: 'other' });
    expect(lastReply(h)).toMatchObject({
      ok: false,
      error: 'That session is not on this computer.',
    });
    expect(h.workspace.turns).not.toHaveBeenCalled();
  });

  it('pages through a stopped conversation without starting or attaching a proxy', async () => {
    const items = Array.from({ length: 151 }, (_, i) => ({
      kind: 'assistant' as const,
      id: String(i),
      text: 'saved',
      turn: 1,
    }));
    const history = vi.fn(async () =>
      snap({ items, pending: [], state: 'idle', queued: ['saved'] }),
    );
    const h = setup({ live: [], workspace: { history } });
    await h.call({ method: 'sessionHistory', sessionId: 's1' });
    expect(lastReply(h)).toMatchObject({
      ok: true,
      result: { before: 1, snap: { items: items.slice(1), queued: ['saved'] } },
    });
    await h.call({
      method: 'sessionHistory',
      sessionId: 's1',
      payload: { before: 1 },
    });
    expect(lastReply(h)).toMatchObject({
      ok: true,
      result: { before: 0, snap: { items: [items[0]] } },
    });
    expect(history).toHaveBeenCalledWith('s1');
    expect(h.tasks.start).not.toHaveBeenCalled();
    expect(h.calls).toEqual([]);
  });

  it('keeps a long reply intact and loads earlier turns on another page', async () => {
    const items = [0, 1, 2].map((i) => ({
      kind: 'assistant' as const,
      id: String(i),
      text: 'x'.repeat(50000),
      turn: i + 1,
    }));
    const h = setup({
      live: [],
      workspace: {
        history: async () => snap({ items, state: 'idle', pending: [] }),
      },
    });
    await h.call({ method: 'sessionHistory', sessionId: 's1' });
    expect(lastReply(h)).toMatchObject({
      result: { before: 2, snap: { items: [items[2]] } },
    });
    expect(jsonBytes(lastReply(h))).toBeLessThan(MAX_FRAME_BYTES);
    await h.call({
      method: 'sessionHistory',
      sessionId: 's1',
      payload: { before: 2 },
    });
    expect(lastReply(h)).toMatchObject({
      result: { before: 1, snap: { items: [items[1]] } },
    });
  });

  it('resolves a missing link only in a unique child project, checking real paths', async () => {
    const path = '/w/client/harness/ui/diffModel.ts';
    const dirs = ['code', 'other'].map((name) => ({
      name,
      path: '/w/' + name,
      isDir: true,
    }));
    const links: Record<string, string> = {
      [path]: '/outside',
      '/w/other/client/harness/ui/diffModel.ts': '/outside',
    };
    const h = setup({ workspace: { tree: async () => dirs }, links });
    const call = () =>
      h.call({ method: 'resolveChatFile', sessionId: 's1', payload: { path } });
    await call();
    expect(lastReply(h)).toMatchObject({
      ok: true,
      result: { path: '/w/code/client/harness/ui/diffModel.ts' },
    });
    delete links['/w/other/client/harness/ui/diffModel.ts'];
    await call();
    expect(lastReply(h)).toMatchObject({
      ok: false,
      error: expect.stringContaining('Multiple projects'),
    });
    delete links[path];
    await call();
    expect(lastReply(h)).toMatchObject({ ok: true, result: { path } });
    await h.call({
      method: 'resolveChatFile',
      sessionId: 's1',
      payload: { path: '/w/../another' },
    });
    expect(lastReply(h)).toMatchObject({ ok: false });
  });

  it('only stages files inside the connected session', async () => {
    const h = setup({ links: { '/w/link': '/outside/file' } });
    for (const path of ['/w/link', '/w/../file', '/outside/file']) {
      await h.call({
        method: 'attachDesktopFile',
        sessionId: 's1',
        payload: { path },
      });
      expect(lastReply(h)).toMatchObject({ ok: false });
    }
    expect(h.workspace.attachDesktopFile).not.toHaveBeenCalled();
    await h.call({
      method: 'attachDesktopFile',
      sessionId: 's1',
      payload: { path: '/w/notes.txt' },
    });
    expect(h.workspace.attachDesktopFile).toHaveBeenCalledWith(
      's1',
      '/w/notes.txt',
    );
  });

  it('readFile outside the session is blocked: .. and a symlink out are never read', async () => {
    const h = setup({ links: { '/w/link': '/etc/passwd' } });
    for (const path of ['/w/../x', '/w/link', '/etc/passwd']) {
      await h.call({ method: 'readFile', sessionId: 's1', payload: { path } });
      expect(lastReply(h)).toMatchObject({
        ok: true,
        result: { kind: 'blocked', reason: 'outside' },
      });
    }
    expect(h.workspace.readFile).not.toHaveBeenCalled();
    await h.call({
      method: 'tree',
      sessionId: 's1',
      payload: { dir: '/w/../' },
    });
    expect(lastReply(h)).toMatchObject({
      ok: false,
      error: 'That folder is outside this session.',
    });
    await h.call({
      method: 'tree',
      sessionId: 's1',
      payload: { dir: '/w/link' },
    });
    expect(lastReply(h)).toMatchObject({ ok: false });
    expect(h.workspace.tree).not.toHaveBeenCalled();
  });

  it('file text over 60,000 characters comes back truncated', async () => {
    const h = setup({
      workspace: {
        readFile: vi.fn(async () => ({
          kind: 'text' as const,
          text: 'x'.repeat(70_000),
          mtime: 1,
          editable: true,
        })),
      },
    });
    await h.call({
      method: 'readFile',
      sessionId: 's1',
      payload: { path: '/w/a' },
    });
    const r = lastReply(h)?.result as { text: string; truncated?: true };
    expect(r.text.length).toBe(60_000);
    expect(r.truncated).toBe(true);
  });

  it('diff over 60,000 characters comes back truncated at a line', async () => {
    const line = `+${'y'.repeat(99)}\n`;
    const h = setup({
      workspace: {
        diff: vi.fn(async () => ({
          diff: line.repeat(700),
          truncated: false,
        })),
      },
    });
    await h.call({
      method: 'diff',
      sessionId: 's1',
      payload: { root: '/w', scope: { kind: 'lastTurn' } },
    });
    const r = lastReply(h)?.result as { diff: string; truncated: boolean };
    expect(r.truncated).toBe(true);
    expect(r.diff.length).toBeLessThanOrEqual(60_000);
    expect(r.diff.endsWith('\n')).toBe(true);
    expect(r.diff.length % line.length).toBe(0);
  });

  it('commit refuses a foreign root (and so do diff and commits)', async () => {
    const h = setup();
    await h.call({
      method: 'commit',
      sessionId: 's1',
      payload: { root: '/elsewhere', paths: ['a.ts'], message: 'Fix' },
    });
    expect(lastReply(h)).toMatchObject({
      ok: false,
      error: 'That repository is not part of this session.',
    });
    await h.call({
      method: 'diff',
      sessionId: 's1',
      payload: { root: '/elsewhere', scope: { kind: 'lastTurn' } },
    });
    expect(lastReply(h)).toMatchObject({ ok: false });
    await h.call({
      method: 'commits',
      sessionId: 's1',
      payload: { root: '/elsewhere' },
    });
    expect(lastReply(h)).toMatchObject({ ok: false });
    expect(h.workspace.commit).not.toHaveBeenCalled();
    expect(h.workspace.diff).not.toHaveBeenCalled();
    expect(h.workspace.commits).not.toHaveBeenCalled();
    // Only the desktop's own discovery decides, never the phone's paths.
    expect(h.workspace.repos).toHaveBeenCalledWith('/w', [], 's1');
    expect(h.workspace.ai.agentPaths).toHaveBeenCalledWith('s1', '/w');
  });

  it('commit accepts a repo the session discovered in a folder of repos', async () => {
    const h = setup({
      workspace: {
        repos: vi.fn(async () => ({
          kind: 'multi' as const,
          repos: [{ root: '/w/api', touched: 0, dirty: 2 }],
          partial: false,
        })),
      },
    });
    await h.call({
      method: 'commit',
      sessionId: 's1',
      payload: { root: '/w/api', paths: ['a.ts'], message: 'Fix' },
    });
    expect(lastReply(h)).toMatchObject({ ok: true, result: { ok: true } });
    expect(h.workspace.commit).toHaveBeenCalledWith('/w/api', ['a.ts'], 'Fix');
  });

  it("diff checks the root against the session's own writes, inside its folder only", async () => {
    const h = setup({
      workspace: {
        ai: {
          ...setup().workspace.ai,
          agentPaths: vi.fn(async () => ['/w/app/a.ts', '/elsewhere/b.ts']),
        },
      },
    });
    await h.call({
      method: 'diff',
      sessionId: 's1',
      payload: {
        root: '/w',
        scope: { kind: 'written', paths: ['/w/app/a.ts'] },
      },
    });
    expect(lastReply(h)).toMatchObject({ ok: true });
    // A repo the session wrote to and then committed is still its repo.
    expect(h.workspace.repos).toHaveBeenCalledWith('/w', ['/w/app/a.ts'], 's1');
    expect(h.workspace.diff).toHaveBeenCalledWith(
      '/w',
      's1',
      { kind: 'written', paths: ['/w/app/a.ts'] },
      '/w',
    );
  });

  it('commit is refused while the session is running', async () => {
    const h = setup({
      workspace: { sessionRunning: vi.fn(async () => true) },
    });
    await h.call({
      method: 'commit',
      sessionId: 's1',
      payload: { root: '/w', paths: ['a.ts'], message: 'Fix' },
    });
    expect(lastReply(h)).toMatchObject({
      ok: false,
      error: 'Wait for Claude to finish before committing.',
    });
    expect(h.workspace.sessionRunning).toHaveBeenCalledWith('s1');
    expect(h.workspace.commit).not.toHaveBeenCalled();
  });

  it('undoTurn, undoPreview, recoveries and restoreRecovery forward to the proxy like send', async () => {
    const h = setup();
    await h.call({ method: 'undoTurn', sessionId: 's1', payload: { turn: 2 } });
    await h.call({
      method: 'undoPreview',
      sessionId: 's1',
      payload: { turn: 3 },
    });
    await h.call({ method: 'recoveries', sessionId: 's1' });
    const ref = 'refs/ugly-code/s1/recovery-1';
    await h.call({
      method: 'restoreRecovery',
      sessionId: 's1',
      payload: { ref },
    });
    expect(h.calls).toEqual([
      { sessionId: 's1', method: 'undoTurn', payload: { turn: 2 } },
      { sessionId: 's1', method: 'undoPreview', payload: { turn: 3 } },
      { sessionId: 's1', method: 'recoveries', payload: undefined },
      { sessionId: 's1', method: 'restoreRecovery', payload: { ref } },
    ]);
    await h.call({
      method: 'undoTurn',
      sessionId: 's1',
      payload: { turn: -1 },
    });
    expect(lastReply(h)).toMatchObject({ ok: false });
    const off = setup({ live: [] });
    await off.call({
      method: 'undoTurn',
      sessionId: 's1',
      payload: { turn: 2 },
    });
    expect(lastReply(off)).toMatchObject({
      ok: false,
      error: 'This session is not running on Work Mac.',
    });
  });
});

describe('host workspace (computer link)', () => {
  async function workspaceWithoutClaude(ensure: () => Promise<unknown>) {
    vi.resetModules();
    const openProxy = vi.fn(async () => ({}));
    vi.doMock('ugly-app/native', () => ({
      native: { cli: { ensure: vi.fn(ensure) } },
      taskEntryUrl: () => '',
    }));
    vi.doMock('../../../client/studio/agent/claudeCliDetect', () => ({
      detectClaudeCli: vi.fn(async () => null),
    }));
    vi.doMock('../../../client/harness/proxy/proxyClient', () => ({
      openProxy,
      proxyTaskId: (h: string, s: string) => `harness:${h}:${s}`,
      sessionIdFromNew: () => 'new-0001',
    }));
    const { createHostWorkspace } =
      await import('../../../client/harness/remote/computerLink');
    const copy = await import('../../../client/studio/agent/claudeCliCopy');
    const ws = createHostWorkspace({
      origin: 'https://code.ugly.bot',
      listSessionRows: async () => [],
      tasks: { liveSessions: async () => [], call: async () => null },
      folders: {
        pickerStart: async () => ({ home: '/h', start: '/h' }),
        listDir: async (p) => ({
          path: p,
          parent: null,
          isRepo: false,
          entries: [],
        }),
        findRepos: async () => ({ repos: [], scannedAt: 0, refreshing: false }),
      },
    });
    return { ws, openProxy, copy };
  }
  const undoMocks = () => {
    vi.doUnmock('ugly-app/native');
    vi.doUnmock('../../../client/studio/agent/claudeCliDetect');
    vi.doUnmock('../../../client/harness/proxy/proxyClient');
    vi.useRealTimers();
    vi.resetModules();
  };

  it('a remote start with no Claude Code starts the install and fails at once, not after the relay gives up', async () => {
    try {
      vi.useFakeTimers();
      const { ws, openProxy, copy } = await workspaceWithoutClaude(
        () => new Promise(() => undefined),
      );
      const started = ws.newSession('/h/app');
      const settled = started.catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(2_000);
      const err = await settled;
      expect(err).toEqual(new Error(copy.CLAUDE_INSTALLING_REMOTE));
      expect(openProxy).not.toHaveBeenCalled();
    } finally {
      undoMocks();
    }
  });

  it('a remote start on an older Studio says where to install', async () => {
    try {
      const { ws, openProxy, copy } = await workspaceWithoutClaude(() =>
        Promise.reject(new Error('NativeUnavailable: cli.ensure')),
      );
      await expect(ws.newSession('/h/app')).rejects.toThrow(
        copy.CLAUDE_NOT_FOUND,
      );
      expect(openProxy).not.toHaveBeenCalled();
    } finally {
      undoMocks();
    }
  });

  it('commit calls commitFiles with { exact: true }; newSession opens a fresh proxy', async () => {
    vi.resetModules();
    const commitFiles = vi.fn(async () => ({ ok: true, out: 'ok' }));
    const openProxy = vi.fn(async () => ({}));
    vi.doMock('ugly-app/native', () => ({
      native: {},
      taskEntryUrl: () => '',
    }));
    vi.doMock('../../../client/studio/panels/gitCommit', () => ({
      commitFiles,
    }));
    vi.doMock('../../../client/studio/agent/claudeCliDetect', () => ({
      detectClaudeCli: vi.fn(async () => '/bin/claude'),
    }));
    vi.doMock('../../../client/harness/proxy/proxyClient', () => ({
      openProxy,
      proxyTaskId: (h: string, s: string) => `harness:${h}:${s}`,
      sessionIdFromNew: () => 'new-0001',
    }));
    try {
      const { createHostWorkspace } =
        await import('../../../client/harness/remote/computerLink');
      const ws = createHostWorkspace({
        origin: 'https://code.ugly.bot',
        listSessionRows: async () => [],
        tasks: { liveSessions: async () => [], call: async () => null },
        folders: {
          pickerStart: async () => ({ home: '/h', start: '/h' }),
          listDir: async (p) => ({
            path: p,
            parent: null,
            isRepo: false,
            entries: [],
          }),
          findRepos: async () => ({
            repos: [],
            scannedAt: 0,
            refreshing: false,
          }),
        },
      });
      expect(await ws.commit('/r', ['a.ts'], 'Fix')).toEqual({
        ok: true,
        out: 'ok',
      });
      expect(commitFiles).toHaveBeenCalledWith('/r', ['a.ts'], 'Fix', {
        exact: true,
      });
      expect(await ws.newSession('/h/app')).toEqual({ sessionId: 'new-0001' });
      expect(openProxy).toHaveBeenCalledWith({
        sessionId: 'new-0001',
        cwd: '/h/app',
        resume: false,
        cliPath: '/bin/claude',
        origin: 'https://code.ugly.bot',
      });
    } finally {
      vi.doUnmock('../../../client/studio/panels/gitCommit');
      vi.doUnmock('../../../client/studio/agent/claudeCliDetect');
      vi.doUnmock('../../../client/harness/proxy/proxyClient');
      vi.resetModules();
    }
  });

  it('newSession with Codex starts it through the host tasks and names the harness', async () => {
    vi.resetModules();
    vi.doMock('ugly-app/native', () => ({
      native: {},
      taskEntryUrl: () => '',
    }));
    try {
      const { createHostWorkspace, CODEX_NOT_FOUND_NEW } =
        await import('../../../client/harness/remote/computerLink');
      const folders = {
        pickerStart: async () => ({ home: '/h', start: '/h' }),
        listDir: async (p: string) => ({
          path: p,
          parent: null,
          isRepo: false,
          entries: [],
        }),
        findRepos: async () => ({
          repos: [],
          scannedAt: 0,
          refreshing: false,
        }),
      };
      const startNewCodex = vi.fn(async () => ({ sessionId: 'thread-1' }));
      const ws = createHostWorkspace({
        origin: undefined,
        listSessionRows: async () => [],
        tasks: {
          liveSessions: async () => [],
          call: async () => null,
          startNewCodex,
        },
        folders,
      });
      expect(await ws.newSession('/h/app', 'codex')).toEqual({
        sessionId: 'thread-1',
        harness: 'codex',
      });
      expect(startNewCodex).toHaveBeenCalledWith('/h/app');
      // A host without Codex routing refuses rather than starting Claude.
      const old = createHostWorkspace({
        origin: undefined,
        listSessionRows: async () => [],
        tasks: { liveSessions: async () => [], call: async () => null },
        folders,
      });
      await expect(old.newSession('/h/app', 'codex')).rejects.toThrow(
        CODEX_NOT_FOUND_NEW,
      );
    } finally {
      vi.doUnmock('ugly-app/native');
      vi.resetModules();
    }
  });

  it('sessionCwd comes from the session index, else the live proxy; running follows the desktop rule', async () => {
    vi.resetModules();
    vi.doMock('ugly-app/native', () => ({
      native: {},
      taskEntryUrl: () => '',
    }));
    try {
      const { createHostWorkspace } =
        await import('../../../client/harness/remote/computerLink');
      let state: ProxySnapshot['state'] = 'idle';
      let queued: string[] = [];
      const ws = createHostWorkspace({
        origin: undefined,
        listSessionRows: async () => [
          {
            sessionId: 'old',
            harness: 'claude',
            title: 't',
            cwd: '/w/old',
            lastActive: 1,
            diskBytes: 1,
            status: 'not_running',
          },
        ],
        tasks: {
          liveSessions: async () => ['fresh'],
          call: async (id, method) =>
            method === 'attach'
              ? snap({ sessionId: id, cwd: '/w/fresh', state, queued })
              : null,
        },
        folders: {
          pickerStart: async () => ({ home: '/h', start: '/h' }),
          listDir: async (p) => ({
            path: p,
            parent: null,
            isRepo: false,
            entries: [],
          }),
          findRepos: async () => ({
            repos: [],
            scannedAt: 0,
            refreshing: false,
          }),
        },
      });
      expect(await ws.sessionCwd('old')).toBe('/w/old');
      expect(await ws.sessionCwd('fresh')).toBe('/w/fresh');
      expect(await ws.sessionCwd('none')).toBeNull();
      expect(await ws.sessionRunning('old')).toBe(false);
      expect(await ws.sessionRunning('fresh')).toBe(false);
      state = 'needs_you';
      expect(await ws.sessionRunning('fresh')).toBe(true);
      state = 'idle';
      queued = ['next'];
      expect(await ws.sessionRunning('fresh')).toBe(true);
    } finally {
      vi.resetModules();
    }
  });
});

function aiComment(i: number, bodyLen = 10) {
  return {
    absPath: `/w/f${i}.ts`,
    repo: '/w',
    relPath: `f${i}.ts`,
    line: i + 1,
    endLine: i + 1,
    opener: '//' as const,
    body: 'b'.repeat(bodyLen),
    rawLines: [`// @ai ${'b'.repeat(bodyLen)}`],
    origin: { kind: 'uncommitted' as const },
    byAgent: false,
    insertedHere: false,
    inSessionChange: false,
  };
}

function scanOf(comments: ReturnType<typeof aiComment>[]) {
  return {
    comments,
    truncated: false,
    timedOut: false,
    scannedAt: 1,
    errors: [],
  };
}

describe('remote host: @ai comments', () => {
  const last = (h: ReturnType<typeof setup>) => h.replies().at(-1);
  const result = (h: ReturnType<typeof setup>) =>
    (last(h) as { result: Record<string, unknown> }).result;

  it('aiComments.list pages under the frame cap and the next page continues', async () => {
    const all = Array.from({ length: 60 }, (_, i) => aiComment(i, 3000));
    const scan = vi.fn(async () => scanOf(all));
    const h = setup({
      workspace: {
        ai: {
          agentPaths: vi.fn(async () => ['/w/a.ts']),
          scan,
          insert: vi.fn(),
          edit: vi.fn(),
          remove: vi.fn(),
        },
      },
    });
    await h.call({ method: 'aiComments.list', sessionId: 's1', payload: {} });
    expect(scan).toHaveBeenCalledWith({
      cwd: '/w',
      sessionId: 's1',
      agentPaths: ['/w/a.ts'],
    });
    const first = result(h) as {
      scanId: string;
      comments: unknown[];
      next: number | null;
    };
    expect(first.comments.length).toBeGreaterThan(0);
    expect(first.comments.length).toBeLessThan(60);
    expect(first.next).toBe(first.comments.length);
    expect(jsonBytes(last(h))).toBeLessThan(MAX_FRAME_BYTES);
    // The page replied: no "too large" error.
    expect(last(h)).toMatchObject({ ok: true });
    let got = first.comments.length;
    let next = first.next;
    while (next !== null) {
      await h.call({
        method: 'aiComments.list',
        sessionId: 's1',
        payload: { scanId: first.scanId, cursor: next },
      });
      const page = result(h) as typeof first;
      expect(page.scanId).toBe(first.scanId);
      got += page.comments.length;
      next = page.next;
    }
    expect(got).toBe(60);
    expect(scan).toHaveBeenCalledTimes(1);
  });

  it('aiComments.list carries the scan errors, bounded, and the noEdit flag', async () => {
    const errors = Array.from(
      { length: 50 },
      (_, i) => `e${i} ${'x'.repeat(2000)}`,
    );
    const h = setup({
      workspace: {
        ai: {
          agentPaths: vi.fn(async () => []),
          scan: vi.fn(async () => ({
            ...scanOf([{ ...aiComment(0), noEdit: true }]),
            errors,
          })),
          insert: vi.fn(),
          edit: vi.fn(),
          remove: vi.fn(),
        },
      },
    });
    await h.call({ method: 'aiComments.list', sessionId: 's1', payload: {} });
    const r = result(h) as {
      errors: string[];
      comments: { noEdit?: boolean }[];
    };
    expect(r.comments[0]?.noEdit).toBe(true);
    expect(r.errors.length).toBe(10);
    expect(r.errors[0]?.startsWith('e0 ')).toBe(true);
    expect(r.errors.every((e) => e.length <= 500)).toBe(true);
  });

  it('one 200 KB comment among small ones is clipped and the cursor passes it', async () => {
    const big = aiComment(1, 200_000);
    const all = [aiComment(0), big, aiComment(2)];
    const h = setup({
      workspace: {
        ai: {
          agentPaths: vi.fn(async () => []),
          scan: vi.fn(async () => scanOf(all)),
          insert: vi.fn(),
          edit: vi.fn(),
          remove: vi.fn(),
        },
      },
    });
    await h.call({ method: 'aiComments.list', sessionId: 's1', payload: {} });
    const page = result(h) as {
      comments: { clipped?: boolean; body: string }[];
      next: number | null;
    };
    expect(last(h)).toMatchObject({ ok: true });
    expect(page.next).toBeNull();
    expect(page.comments).toHaveLength(3);
    expect(page.comments[1].clipped).toBe(true);
    expect(page.comments[1].body.length).toBe(4000);
    expect(page.comments[0].clipped).toBeUndefined();
    expect(jsonBytes(last(h))).toBeLessThan(MAX_FRAME_BYTES);
  });

  it('an expired or unknown scanId rescans and starts from cursor 0', async () => {
    const scan = vi.fn(async () => scanOf([aiComment(0), aiComment(1)]));
    const h = setup({
      workspace: {
        ai: {
          agentPaths: vi.fn(async () => []),
          scan,
          insert: vi.fn(),
          edit: vi.fn(),
          remove: vi.fn(),
        },
      },
    });
    await h.call({ method: 'aiComments.list', sessionId: 's1', payload: {} });
    const a = result(h) as { scanId: string };
    h.advance(61_000);
    await h.call({
      method: 'aiComments.list',
      sessionId: 's1',
      payload: { scanId: a.scanId, cursor: 1 },
    });
    const b = result(h) as { scanId: string; comments: unknown[] };
    expect(b.scanId).not.toBe(a.scanId);
    expect(b.comments).toHaveLength(2);
    expect(scan).toHaveBeenCalledTimes(2);
    await h.call({
      method: 'aiComments.list',
      sessionId: 's1',
      payload: { scanId: 'not-a-scan', cursor: 1 },
    });
    expect((result(h) as { comments: unknown[] }).comments).toHaveLength(2);
    expect(scan).toHaveBeenCalledTimes(3);
  });

  it('insert uses the session cwd, not a phone-sent one', async () => {
    const h = setup();
    await h.call({
      method: 'aiComments.insert',
      sessionId: 's1',
      payload: {
        cwd: '/etc',
        path: '/w/a.ts',
        beforeLine: 2,
        expectLine: 'x',
        text: 'why?',
      },
    });
    expect(last(h)).toMatchObject({ ok: true, result: { ok: true, line: 3 } });
    expect(h.workspace.ai.insert).toHaveBeenCalledWith({
      cwd: '/w',
      path: '/w/a.ts',
      beforeLine: 2,
      expectLine: 'x',
      text: 'why?',
    });
  });

  it('aiComments.insert refuses a path outside the session', async () => {
    const h = setup({ links: { '/w/link': '/etc/passwd' } });
    for (const path of ['/w/../x', '/w/link', '/etc/passwd']) {
      await h.call({
        method: 'aiComments.insert',
        sessionId: 's1',
        payload: { path, beforeLine: 1, expectLine: 'x', text: 'hi' },
      });
      expect(last(h)).toMatchObject({ ok: false });
    }
    await h.call({
      method: 'aiComments.edit',
      sessionId: 's1',
      payload: {
        path: '/etc/passwd',
        line: 1,
        rawLines: ['// @ai a'],
        text: 'b',
      },
    });
    await h.call({
      method: 'aiComments.remove',
      sessionId: 's1',
      payload: { path: '/etc/passwd', line: 1, rawLines: ['// @ai a'] },
    });
    expect(last(h)).toMatchObject({ ok: false });
    expect(h.workspace.ai.insert).not.toHaveBeenCalled();
    expect(h.workspace.ai.edit).not.toHaveBeenCalled();
    expect(h.workspace.ai.remove).not.toHaveBeenCalled();
  });

  it('edit and remove use the session cwd; a failed write replies with the exact error', async () => {
    const h = setup({
      workspace: {
        ai: {
          agentPaths: vi.fn(async () => []),
          scan: vi.fn(),
          insert: vi.fn(async () => ({
            ok: false as const,
            error: 'The file changed; reload and try again.',
          })),
          edit: vi.fn(async () => ({ ok: true as const, line: 4 })),
          remove: vi.fn(async () => ({ ok: true as const, line: 4 })),
        },
      },
    });
    await h.call({
      method: 'aiComments.edit',
      sessionId: 's1',
      payload: {
        cwd: '/etc',
        path: '/w/a.ts',
        line: 4,
        rawLines: ['// @ai a'],
        text: 'b',
      },
    });
    expect(h.workspace.ai.edit).toHaveBeenCalledWith({
      cwd: '/w',
      path: '/w/a.ts',
      line: 4,
      rawLines: ['// @ai a'],
      text: 'b',
    });
    await h.call({
      method: 'aiComments.remove',
      sessionId: 's1',
      payload: {
        cwd: '/etc',
        path: '/w/a.ts',
        line: 4,
        rawLines: ['// @ai a'],
      },
    });
    expect(h.workspace.ai.remove).toHaveBeenCalledWith({
      cwd: '/w',
      path: '/w/a.ts',
      line: 4,
      rawLines: ['// @ai a'],
    });
    await h.call({
      method: 'aiComments.insert',
      sessionId: 's1',
      payload: { path: '/w/a.ts', beforeLine: 1, expectLine: 'x', text: 'hi' },
    });
    expect(last(h)).toMatchObject({
      ok: true,
      result: {
        ok: false,
        error: 'The file changed; reload and try again.',
      },
    });
  });

  it('a write drops the cached scan so the next list rescans', async () => {
    const scan = vi.fn(async () => scanOf([aiComment(0)]));
    const h = setup({
      workspace: {
        ai: {
          agentPaths: vi.fn(async () => []),
          scan,
          insert: vi.fn(async () => ({ ok: true as const, line: 1 })),
          edit: vi.fn(),
          remove: vi.fn(),
        },
      },
    });
    await h.call({ method: 'aiComments.list', sessionId: 's1', payload: {} });
    const a = result(h) as { scanId: string };
    await h.call({
      method: 'aiComments.insert',
      sessionId: 's1',
      payload: { path: '/w/a.ts', beforeLine: 1, expectLine: 'x', text: 'hi' },
    });
    await h.call({
      method: 'aiComments.list',
      sessionId: 's1',
      payload: { scanId: a.scanId, cursor: 0 },
    });
    expect(scan).toHaveBeenCalledTimes(2);
  });

  it('aiComments.message builds the same string as the desktop builder', async () => {
    const all = [aiComment(0), aiComment(1), aiComment(2)];
    const scan = vi.fn(async () => scanOf(all));
    const h = setup({
      workspace: {
        ai: {
          agentPaths: vi.fn(async () => []),
          scan,
          insert: vi.fn(),
          edit: vi.fn(),
          remove: vi.fn(),
        },
      },
    });
    await h.call({
      method: 'aiComments.message',
      sessionId: 's1',
      payload: {
        keys: [
          { absPath: '/w/f2.ts', line: 3 },
          { absPath: '/w/nope.ts', line: 1 },
          { absPath: '/w/f0.ts', line: 1 },
        ],
      },
    });
    const want = aiCommentsMessage(
      [all[2], all[0]].map((c) => ({
        absPath: c.absPath,
        line: c.line,
        body: c.body,
      })),
      '/w',
    ).text;
    expect(result(h)).toEqual({ text: want });
    // A second call inside 60 s reuses the scan.
    await h.call({
      method: 'aiComments.message',
      sessionId: 's1',
      payload: { keys: [{ absPath: '/w/f1.ts', line: 2 }] },
    });
    expect(scan).toHaveBeenCalledTimes(1);
  });

  it('unknown session is refused for every ai method', async () => {
    const h = setup();
    for (const [method, payload] of [
      ['aiComments.list', {}],
      ['aiComments.message', { keys: [] }],
      [
        'aiComments.insert',
        { path: '/w/a.ts', beforeLine: 1, expectLine: '', text: 'x' },
      ],
    ] as const) {
      await h.call({ method, sessionId: 'other', payload });
      expect(last(h)).toMatchObject({
        ok: false,
        error: 'That session is not on this computer.',
      });
    }
    expect(h.workspace.ai.scan).not.toHaveBeenCalled();
    expect(h.workspace.ai.insert).not.toHaveBeenCalled();
  });

  it('a bad payload is refused', async () => {
    const h = setup();
    await h.call({
      method: 'aiComments.list',
      sessionId: 's1',
      payload: { cursor: -2 },
    });
    expect(last(h)).toMatchObject({ ok: false });
    expect(h.workspace.ai.scan).not.toHaveBeenCalled();
  });
});

describe('host workspace ai (computer link)', () => {
  it('agentPaths is built like the desktop list: live items or history, resolved, plus changed files; null when unknown', async () => {
    vi.resetModules();
    vi.doMock('ugly-app/native', () => ({
      native: {},
      taskEntryUrl: () => '',
    }));
    try {
      const { createHostWorkspace } =
        await import('../../../client/harness/remote/computerLink');
      const tool = (id: string, name: string, paths: string[]) => ({
        kind: 'tool' as const,
        id,
        turn: 1,
        name,
        input: {},
        status: 'done' as const,
        paths,
      });
      const loadHistory = vi.fn(async (id: string) => {
        if (id === 'broken') throw new Error('no transcript');
        if (id === 'empty') return [];
        return [
          {
            type: 'assistant',
            uuid: 'a1',
            session_id: id,
            parent_tool_use_id: null,
            message: {
              role: 'assistant',
              content: [
                {
                  type: 'tool_use',
                  id: 't1',
                  name: 'Write',
                  input: { file_path: 'src/old.ts', content: 'x' },
                },
              ],
            },
          },
        ];
      });
      const changedSince = vi.fn(async () => ({
        root: '/w',
        entries: [{ path: '/w/changed.ts', change: 'edited' as const }],
      }));
      const ws = createHostWorkspace({
        origin: undefined,
        listSessionRows: async () => [],
        tasks: {
          liveSessions: async () => ['live'],
          call: async () =>
            snap({
              items: [
                tool('1', 'Write', ['/w/a.ts']),
                tool('2', 'Edit', ['src/b.ts']),
                tool('3', 'Bash', []),
              ],
            }),
        },
        folders: {} as HostWorkspace['folders'],
        loadHistory: loadHistory as never,
        changedSince,
      });
      const live = await ws.ai.agentPaths('live', '/w');
      expect([...(live ?? [])].sort()).toEqual([
        '/w/a.ts',
        '/w/changed.ts',
        '/w/src/b.ts',
      ]);
      expect(loadHistory).not.toHaveBeenCalled();
      // Idle: the transcript, resolved against the session folder.
      const idle = await ws.ai.agentPaths('idle', '/w');
      expect([...(idle ?? [])].sort()).toEqual([
        '/w/changed.ts',
        '/w/src/old.ts',
      ]);
      // Unknown: fail closed (the scan then counts those comments as the agent's).
      expect(await ws.ai.agentPaths('broken', '/w')).toBeNull();
      expect(await ws.ai.agentPaths('empty', '/w')).toBeNull();
      // Per turn, only what the write tools wrote (no changed-since files).
      expect(await ws.ai.turnPaths?.('live', '/w')).toEqual([
        { turn: 1, paths: ['/w/a.ts', '/w/src/b.ts'] },
      ]);
      expect(await ws.ai.turnPaths?.('idle', '/w')).toEqual([
        { turn: 0, paths: ['/w/src/old.ts'] },
      ]);
      expect(await ws.ai.turnPaths?.('broken', '/w')).toEqual([]);
    } finally {
      vi.resetModules();
    }
  });

  it("the host scans with each turn's written files", async () => {
    const scan = vi.fn(async () => scanOf([]));
    const h = setup({
      workspace: {
        ai: {
          agentPaths: vi.fn(async () => ['/w/a.ts']),
          turnPaths: vi.fn(async () => [{ turn: 2, paths: ['/w/a.ts'] }]),
          scan,
          insert: vi.fn(),
          edit: vi.fn(),
          remove: vi.fn(),
        },
      },
    });
    await h.call({ method: 'aiComments.list', sessionId: 's1', payload: {} });
    expect(scan).toHaveBeenCalledWith({
      cwd: '/w',
      sessionId: 's1',
      agentPaths: ['/w/a.ts'],
      turnPaths: [{ turn: 2, paths: ['/w/a.ts'] }],
    });
  });

  it('the host scans with agentPathsUnknown when the agent paths cannot be learned', async () => {
    const scan = vi.fn(async () => scanOf([]));
    const h = setup({
      workspace: {
        ai: {
          agentPaths: vi.fn(async () => null),
          scan,
          insert: vi.fn(),
          edit: vi.fn(),
          remove: vi.fn(),
        },
      },
    });
    await h.call({ method: 'aiComments.list', sessionId: 's1', payload: {} });
    expect(scan).toHaveBeenCalledWith({
      cwd: '/w',
      sessionId: 's1',
      agentPaths: [],
      agentPathsUnknown: true,
    });
  });
});

describe('favorites and names from a phone', () => {
  const lastReply = (h: ReturnType<typeof setup>) =>
    h.posts.filter((p) => p.name === 'remoteReply').at(-1)?.input;
  it('are written on this computer', async () => {
    const shelf = {
      favorites: vi.fn(async () => []),
      markSessionsSeen: vi.fn(async () => undefined),
      setFavorite: vi.fn(async () => undefined),
      rename: vi.fn(async (_id: string, t: string) => t),
    };
    const h = setup({ live: [], shelf });
    await h.call({
      method: 'setFavorite',
      payload: { sessionId: 's9', favorite: true },
    });
    expect(shelf.setFavorite).toHaveBeenCalledWith('s9', true);
    const marks = [{ sessionId: 's9', at: 100 }];
    await h.call({ method: 'markSessionsSeen', payload: marks });
    expect(shelf.markSessionsSeen).toHaveBeenCalledWith(marks);
    await h.call({
      method: 'markSessionsSeen',
      payload: [{ sessionId: 's9', at: 1000001 }],
    });
    expect(shelf.markSessionsSeen).toHaveBeenCalledTimes(1);
    expect(lastReply(h)).toMatchObject({ ok: false });
    await h.call({ method: 'markSessionsSeen', payload: marks });
    expect(lastReply(h)).toMatchObject({ ok: true });
    await h.call({
      method: 'renameSession',
      payload: { sessionId: 's9', title: 'Login fix' },
    });
    expect(lastReply(h)).toMatchObject({
      ok: true,
      result: { ok: true, title: 'Login fix' },
    });
    await h.call({
      method: 'setFavorite',
      payload: { sessionId: '../x', favorite: true },
    });
    expect(lastReply(h)).toMatchObject({ ok: false });
    expect(shelf.setFavorite).toHaveBeenCalledTimes(1);
  });
});

describe('remoteRows', () => {
  it('marks favorites, and an old one is listed past the cap', async () => {
    vi.doMock('ugly-app/native', () => ({
      native: {},
      taskEntryUrl: () => '',
    }));
    const { remoteRows } =
      await import('../../../client/harness/remote/computerLink');
    const rows = ['old', 'mid', 'new'].map((sessionId, i) => ({
      sessionId,
      harness: 'claude' as const,
      title: sessionId,
      cwd: '/w',
      lastActive: i,
      diskBytes: 1,
      status: 'not_running' as const,
    }));
    const out = remoteRows(rows, [], 2, 0, {
      favorites: new Set(['old']),
    });
    expect(out.map((r) => [r.sessionId, r.favorite])).toEqual([
      ['new', false],
      ['old', true],
    ]);
  });

  it('newest first, status from live proxies, repo name only', async () => {
    vi.doMock('ugly-app/native', () => ({
      native: {},
      taskEntryUrl: () => '',
    }));
    const { remoteRows } =
      await import('../../../client/harness/remote/computerLink');
    const row = (sessionId: string, lastActive: number) => ({
      sessionId,
      harness: 'claude' as const,
      title: sessionId,
      cwd: `/w/${sessionId}-repo`,
      lastActive,
      diskBytes: 1,
      status: 'not_running' as const,
    });
    const out = remoteRows(
      [row('a', 1), row('b', 3), row('c', 2), row('bad/id', 9)],
      [
        { sessionId: 'b', state: 'needs_you', pending: 2 },
        { sessionId: 'c', state: 'running', pending: 0 },
      ],
    );
    expect(out).toEqual([
      {
        sessionId: 'b',
        title: 'b',
        repo: 'b-repo',
        lastActive: 3,
        status: 'needs_you',
        pending: 2,
        harness: 'claude',
      },
      {
        sessionId: 'c',
        title: 'c',
        repo: 'c-repo',
        lastActive: 2,
        status: 'working',
        pending: 0,
        harness: 'claude',
      },
      {
        sessionId: 'a',
        title: 'a',
        repo: 'a-repo',
        lastActive: 1,
        status: 'not_running',
        pending: 0,
        harness: 'claude',
      },
    ]);
  });

  it('a resting session with a running sub-agent is working', async () => {
    vi.doMock('ugly-app/native', () => ({
      native: {},
      taskEntryUrl: () => '',
    }));
    const { remoteRows } =
      await import('../../../client/harness/remote/computerLink');
    const out = remoteRows(
      [
        {
          sessionId: 'a',
          harness: 'claude' as const,
          title: 'a',
          cwd: '/w/a',
          lastActive: 1,
          diskBytes: 1,
          status: 'not_running' as const,
        },
      ],
      [
        {
          sessionId: 'a',
          state: 'idle',
          pending: 0,
          agents: 1,
          agentRows: [
            { id: 'agent-1', description: 'Review', status: 'running' },
          ],
        },
      ],
    );
    expect(out[0]?.status).toBe('working');
    expect(out[0]?.agentRows).toEqual([
      { id: 'agent-1', description: 'Review', status: 'running' },
    ]);
  });

  it('lists a live session with no index row yet as a new session', async () => {
    vi.doMock('ugly-app/native', () => ({
      native: {},
      taskEntryUrl: () => '',
    }));
    const { remoteRows } =
      await import('../../../client/harness/remote/computerLink');
    const out = remoteRows(
      [],
      [
        {
          sessionId: 'thread-new',
          state: 'idle',
          pending: 0,
          harness: 'codex',
          cwd: '/w/app',
        },
        // No folder known: not listed.
        { sessionId: 'nofolder', state: 'idle', pending: 0, harness: 'claude' },
      ],
      undefined,
      42,
    );
    expect(out).toEqual([
      {
        sessionId: 'thread-new',
        title: 'New session',
        repo: 'app',
        lastActive: 42,
        status: 'idle',
        pending: 0,
        harness: 'codex',
      },
    ]);
  });

  it('lists Codex rows with their harness and live status', async () => {
    vi.doMock('ugly-app/native', () => ({
      native: {},
      taskEntryUrl: () => '',
    }));
    const { remoteRows } =
      await import('../../../client/harness/remote/computerLink');
    const out = remoteRows(
      [
        {
          sessionId: 'thread-1',
          harness: 'codex',
          title: 'Codex work',
          cwd: '/w/app',
          lastActive: 5,
          diskBytes: 1,
          status: 'not_running',
        },
      ],
      [
        {
          sessionId: 'thread-1',
          state: 'needs_you',
          pending: 1,
          harness: 'codex',
        },
      ],
    );
    expect(out).toEqual([
      {
        sessionId: 'thread-1',
        title: 'Codex work',
        repo: 'app',
        lastActive: 5,
        status: 'needs_you',
        pending: 1,
        harness: 'codex',
      },
    ]);
  });
});

describe('remoteRows: forks', () => {
  const load = async () => {
    vi.doMock('ugly-app/native', () => ({
      native: {},
      taskEntryUrl: () => '',
    }));
    return import('../../../client/harness/remote/computerLink');
  };
  const row = (
    sessionId: string,
    lastActive: number,
    fork?: { createdAt: number },
  ) => ({
    sessionId,
    harness: 'claude' as const,
    title: sessionId,
    cwd: '/w/app',
    lastActive,
    diskBytes: 1,
    status: 'not_running' as const,
    ...(fork !== undefined
      ? {
          fork: {
            sourceSessionId: 'src',
            rootSessionId: 'src',
            status: 'active' as const,
            sourceTitle: 'The source',
            createdAt: fork.createdAt,
          },
        }
      : {}),
  });

  it('a fork names its source, is as recent as its making, and is done once unseen', async () => {
    const { remoteRows } = await load();
    const rows = [
      row('new', 10, { createdAt: 50 }),
      row('done', 70, { createdAt: 50 }),
      row('seen', 71, { createdAt: 50 }),
      row('src', 60),
    ];
    const out = remoteRows(rows, [], undefined, 100, {
      seen: { since: 0, seen: { seen: 80 } },
    });
    expect(out.map((r) => [r.sessionId, r.lastActive, r.fork?.done])).toEqual([
      ['seen', 71, undefined],
      ['done', 70, true],
      ['src', 60, undefined],
      ['new', 50, undefined],
    ]);
    expect(out.map((r) => r.unreadAt)).toEqual([undefined, 70, 60, undefined]);
    expect(out[1]?.fork).toEqual({
      sourceSessionId: 'src',
      rootSessionId: 'src',
      sourceTitle: 'The source',
      status: 'active',
      done: true,
    });
    // A fork's folder is a worktree named by an id: the row names its repo.
    const wt = {
      ...row('wt', 1, { createdAt: 1 }),
      cwd: '/h/.ugly-code/forks/7715ca53/wt/7715ca53',
    };
    expect(
      remoteRows([{ ...wt, fork: { ...wt.fork!, repoRoot: '/w/app' } }], [])[0]
        ?.repo,
    ).toBe('app');
    // Seen times unknown: nothing is called finished.
    expect(remoteRows(rows, []).filter((r) => r.fork?.done === true)).toEqual(
      [],
    );
  });

  it('finished forks and a session asked for by id are listed past the newest', async () => {
    const { remoteRows } = await load();
    const rows = [
      row('a', 90),
      row('b', 80),
      row('done', 20, { createdAt: 10 }),
      row('old', 5),
      row('older', 4),
    ];
    const seen = { since: 0, seen: {} };
    const ids = (o: { include?: string }): string[] =>
      remoteRows(rows, [], 2, 100, { seen, ...o }).map((r) => r.sessionId);
    expect(ids({})).toEqual(['a', 'b', 'done']);
    expect(ids({ include: 'older' })).toEqual(['a', 'b', 'done', 'older']);
    expect(ids({ include: 'a' })).toEqual(['a', 'b', 'done']);
  });
});

describe('host tasks: Claude and Codex proxies (computer link)', () => {
  it('a fork from the start has no transcript: it is listed from its record and starts as a new session', async () => {
    vi.doMock('ugly-app/native', () => ({
      native: {},
      taskEntryUrl: () => '',
    }));
    const { createHostTasks } =
      await import('../../../client/harness/remote/computerLink');
    const base = {
      harness: 'claude' as const,
      sourceSessionId: 'src',
      rootSessionId: 'src',
      repoRoot: '/r',
      sourceCwd: '/r',
      baseCommit: 'c',
      baseIsTurnEnd: true,
      title: 'Try again',
      createdAt: 5,
      status: 'active' as const,
    };
    const records = [
      {
        ...base,
        forkId: 'zero',
        sourceTurn: 0,
        cwd: '/w/zero',
        worktree: '/w/zero',
      },
      // Its transcript is gone: a record alone does not bring it back.
      {
        ...base,
        forkId: 'gone',
        sourceTurn: 2,
        cwd: '/w/gone',
        worktree: '/w/gone',
      },
    ];
    let indexed: unknown[] = [];
    const open = vi.fn(async () => ({}));
    const t = createHostTasks({
      origin: undefined,
      listSessionRows: async () => indexed as never,
      forkRecords: async () => records,
      task: {
        enum: async () => [],
        call: async () => ({}),
        listen: () => () => undefined,
      },
      findClaude: async () => ({ path: '/bin/claude' }),
      open,
    });
    expect((await t.listRows([])).map((r) => [r.sessionId, r.cwd])).toEqual([
      ['zero', '/w/zero'],
    ]);
    await t.start('zero');
    expect(open).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: 'zero',
        cwd: '/w/zero',
        resume: false,
      }),
    );
    // After its first message it has a transcript and is resumed.
    indexed = [
      {
        sessionId: 'zero',
        harness: 'claude',
        title: 'z',
        cwd: '/w/zero',
        lastActive: 9,
        diskBytes: 1,
        status: 'not_running',
      },
    ];
    await t.start('zero');
    expect(open).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: 'zero', resume: true }),
    );
  });

  type Task = { id: string; status: string; params?: unknown };
  async function hostTasks(o: {
    tasks: Task[];
    status?: Record<string, unknown>;
    /** Tasks whose status call fails. */
    silent?: string[];
    rows?: SessionRowLike[];
    codexPath?: string | null;
    newId?: string;
    threadWaitMs?: number;
  }) {
    vi.doMock('ugly-app/native', () => ({
      native: {},
      taskEntryUrl: () => '',
    }));
    const { createHostTasks, CODEX_NOT_FOUND_PHONE } =
      await import('../../../client/harness/remote/computerLink');
    const calls: { id: string; method: string; payload?: unknown }[] = [];
    const listened: string[] = [];
    const open = vi.fn(async () => ({}));
    const findClaude = vi.fn(async () => ({ path: '/bin/claude' }));
    const findCodex = vi.fn(async () =>
      o.codexPath === undefined ? '/Users/me/.local/bin/codex' : o.codexPath,
    );
    const t = createHostTasks({
      origin: 'https://code.ugly.bot',
      listSessionRows: async () => (o.rows ?? []) as never,
      task: {
        enum: async () => o.tasks,
        call: async (id, method, payload) => {
          calls.push({ id, method, payload });
          if (method === 'status' && o.silent?.includes(id))
            throw new Error('timed out after 1500 ms');
          if (method === 'status')
            return o.status?.[id] ?? { state: 'idle', pending: 0 };
          return { ok: true };
        },
        listen: (id) => {
          listened.push(id);
          return () => undefined;
        },
      },
      findClaude,
      findCodex,
      open,
      newId: () => o.newId ?? 'page-0001',
      sleep: async () => undefined,
      ...(o.threadWaitMs !== undefined ? { threadWaitMs: o.threadWaitMs } : {}),
    });
    return {
      t,
      calls,
      listened,
      open,
      findClaude,
      findCodex,
      CODEX_NOT_FOUND_PHONE,
    };
  }
  type SessionRowLike = {
    sessionId: string;
    harness: 'claude' | 'codex';
    title: string;
    cwd: string;
    lastActive: number;
    diskBytes: number;
    status: 'not_running';
  };
  const row = (
    sessionId: string,
    harness: 'claude' | 'codex',
  ): SessionRowLike => ({
    sessionId,
    harness,
    title: sessionId,
    cwd: '/w/app',
    lastActive: 1,
    diskBytes: 1,
    status: 'not_running',
  });

  it('lists live sessions from both prefixes; a new Codex task by its thread id', async () => {
    const { t, calls, listened } = await hostTasks({
      tasks: [
        { id: 'harness:claude:c1', status: 'running' },
        {
          id: 'harness:codex:thread-old',
          status: 'running',
          params: { sessionId: 'thread-old', resume: true },
        },
        {
          id: 'harness:codex:page-1',
          status: 'running',
          params: { sessionId: 'page-1', resume: false },
        },
        { id: 'harness:claude:gone', status: 'exited' },
        { id: 'harness-index', status: 'running' },
      ],
      status: {
        'harness:codex:page-1': {
          state: 'needs_you',
          pending: 1,
          sessionId: 'thread-new',
        },
      },
    });
    expect((await t.liveSessions()).sort()).toEqual([
      'c1',
      'thread-new',
      'thread-old',
    ]);
    await t.call('thread-new', 'attach');
    await t.call('thread-old', 'send', { text: 'hi' });
    await t.call('c1', 'attach');
    t.listen('thread-new', () => undefined);
    expect(calls.filter((c) => c.method !== 'status').map((c) => c.id)).toEqual(
      ['harness:codex:page-1', 'harness:codex:thread-old', 'harness:claude:c1'],
    );
    expect(listened).toEqual(['harness:codex:page-1']);
    expect(t.harnessOf('thread-new')).toBe('codex');
    expect(t.harnessOf('c1')).toBe('claude');
  });

  it('live statuses carry the harness and the thread id', async () => {
    const { t } = await hostTasks({
      tasks: [
        { id: 'harness:claude:c1', status: 'running' },
        {
          id: 'harness:codex:page-1',
          status: 'running',
          params: { resume: false },
        },
      ],
      status: {
        'harness:codex:page-1': {
          state: 'needs_you',
          pending: 2,
          sessionId: 'thread-new',
        },
      },
    });
    const st = await t.liveStatuses();
    expect(st.sort((a, b) => a.sessionId.localeCompare(b.sessionId))).toEqual([
      { sessionId: 'c1', state: 'idle', pending: 0, harness: 'claude' },
      {
        sessionId: 'thread-new',
        state: 'needs_you',
        pending: 2,
        harness: 'codex',
      },
    ]);
  });

  it('a session that is not running routes by its index row harness', async () => {
    const { t, calls } = await hostTasks({
      tasks: [],
      rows: [row('thread-9', 'codex'), row('c9', 'claude')],
    });
    await t.listRows([]);
    await t.call('thread-9', 'status');
    await t.call('c9', 'status');
    expect(calls.map((c) => c.id)).toEqual([
      'harness:codex:thread-9',
      'harness:claude:c9',
    ]);
    expect(t.harnessOf('thread-9')).toBe('codex');
  });

  it('start resumes a Codex row with Codex by its path', async () => {
    const { t, open, findClaude } = await hostTasks({
      tasks: [],
      rows: [row('thread-9', 'codex')],
    });
    await t.start('thread-9');
    expect(open).toHaveBeenCalledWith({
      sessionId: 'thread-9',
      cwd: '/w/app',
      resume: true,
      harness: 'codex',
      cliPath: '/Users/me/.local/bin/codex',
      origin: 'https://code.ugly.bot',
    });
    expect(findClaude).not.toHaveBeenCalled();
  });

  it('start reuses a new-session task that runs the thread', async () => {
    const { t, open, calls } = await hostTasks({
      tasks: [
        {
          id: 'harness:codex:page-1',
          status: 'running',
          params: { sessionId: 'page-1', resume: false },
        },
      ],
      status: {
        'harness:codex:page-1': {
          state: 'idle',
          pending: 0,
          sessionId: 'thread-9',
        },
      },
      rows: [row('thread-9', 'codex')],
    });
    await t.start('thread-9');
    await t.call('thread-9', 'attach');
    expect(calls.at(-1)?.id).toBe('harness:codex:page-1');
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('start fails, and starts nothing, while a new-session task cannot answer', async () => {
    const { t, open } = await hostTasks({
      tasks: [
        {
          id: 'harness:codex:page-1',
          status: 'running',
          params: { sessionId: 'page-1', resume: false },
        },
      ],
      silent: ['harness:codex:page-1'],
      rows: [row('thread-9', 'codex')],
    });
    await expect(t.start('thread-9')).rejects.toThrow(
      /did not say which thread/,
    );
    expect(open).not.toHaveBeenCalled();
  });

  it('start fails at once when Codex is not on the computer', async () => {
    const { t, open, CODEX_NOT_FOUND_PHONE } = await hostTasks({
      tasks: [],
      rows: [row('thread-9', 'codex')],
      codexPath: null,
    });
    await expect(t.start('thread-9')).rejects.toThrow(CODEX_NOT_FOUND_PHONE);
    expect(open).not.toHaveBeenCalled();
  });

  it('a new Codex session from a phone opens Codex fresh and answers with its thread id', async () => {
    let named = false;
    const { t, open, calls } = await hostTasks({
      tasks: [
        {
          id: 'harness:codex:page-new',
          status: 'running',
          params: { sessionId: 'page-new', cwd: '/w/app', resume: false },
        },
      ],
      status: {
        get 'harness:codex:page-new'() {
          // Codex names the thread on the second poll.
          const r = named
            ? { state: 'idle', pending: 0, sessionId: 'thread-new' }
            : { state: 'idle', pending: 0 };
          named = true;
          return r;
        },
      },
      newId: 'page-new',
    });
    expect(await t.startNewCodex('/w/app')).toEqual({
      sessionId: 'thread-new',
    });
    expect(open).toHaveBeenCalledWith({
      sessionId: 'page-new',
      cwd: '/w/app',
      resume: false,
      harness: 'codex',
      cliPath: '/Users/me/.local/bin/codex',
      origin: 'https://code.ugly.bot',
    });
    // Both the thread id and the page id reach the task.
    await t.call('thread-new', 'attach');
    await t.call('page-new', 'attach');
    expect(calls.filter((c) => c.method === 'attach').map((c) => c.id)).toEqual(
      ['harness:codex:page-new', 'harness:codex:page-new'],
    );
    // The live status carries the folder, so the phone lists it before the index does.
    expect(await t.liveStatuses()).toEqual([
      {
        sessionId: 'thread-new',
        state: 'idle',
        pending: 0,
        harness: 'codex',
        cwd: '/w/app',
      },
    ]);
  });

  it('a new Codex session falls back to its page id when Codex never names the thread', async () => {
    const { t } = await hostTasks({
      tasks: [],
      newId: 'page-slow',
      threadWaitMs: 0,
    });
    expect(await t.startNewCodex('/w/app')).toEqual({
      sessionId: 'page-slow',
    });
  });

  it('a new Codex session fails at once when Codex is not on the computer', async () => {
    const { t, open } = await hostTasks({ tasks: [], codexPath: null });
    const { CODEX_NOT_FOUND_NEW } =
      await import('../../../client/harness/remote/computerLink');
    await expect(t.startNewCodex('/w/app')).rejects.toThrow(
      CODEX_NOT_FOUND_NEW,
    );
    expect(open).not.toHaveBeenCalled();
  });

  it('start still resumes a Claude row with Claude', async () => {
    const { t, open, findCodex } = await hostTasks({
      tasks: [],
      rows: [row('c9', 'claude')],
    });
    await t.start('c9');
    expect(open).toHaveBeenCalledWith({
      sessionId: 'c9',
      cwd: '/w/app',
      resume: true,
      cliPath: '/bin/claude',
      origin: 'https://code.ugly.bot',
    });
    expect(findCodex).not.toHaveBeenCalled();
  });
});

describe('remote host: forks and list', () => {
  it('list passes the session a phone asks for; without a fork service, forks are refused', async () => {
    const asked: unknown[] = [];
    const h = setup({
      rows: async (include?: string) => {
        asked.push(include);
        return [];
      },
    });
    await h.call({ method: 'list' });
    await h.call({ method: 'list', payload: { include: 's9' } });
    await h.call({ method: 'list', payload: { include: '../x' } });
    expect(asked).toEqual([undefined, 's9']);
    await h.call({ method: 'forkList', sessionId: 's1' });
    expect(h.replies().map((r) => r.ok)).toEqual([true, true, false, false]);
    expect(h.replies().at(-1)?.error).toBe(
      'Forks are not available on this computer.',
    );
  });
});

describe('remote host: heartbeat and going away', () => {
  const beats = (h: ReturnType<typeof setup>) =>
    h.posts.filter((p) => p.name === 'remoteHeartbeat').map((p) => p.input);

  it('sends a heartbeat with health after registering on open, then every 60 s', async () => {
    const h = setup();
    h.openCbs.forEach((cb) => cb());
    await vi.advanceTimersByTimeAsync(0);
    expect(h.posts.map((p) => p.name).slice(0, 2)).toEqual([
      'remoteRegisterComputer',
      'remoteHeartbeat',
    ]);
    expect(beats(h)).toEqual([{ computerId: ME, health: HEALTH }]);
    // Ticks inside the minute send nothing more.
    h.advance(HEARTBEAT_MS - 1000);
    await h.host.tick();
    expect(beats(h)).toHaveLength(1);
    h.advance(1000);
    await h.host.tick();
    expect(beats(h)).toHaveLength(2);
    h.advance(HEARTBEAT_MS);
    await h.host.tick();
    expect(beats(h)).toHaveLength(3);
  });

  it('a host created after the link opened beats on its first tick', async () => {
    const h = setup();
    await h.host.register();
    await h.host.tick();
    expect(beats(h)).toEqual([{ computerId: ME, health: HEALTH }]);
  });

  it('a failing health check skips the beat and never throws', async () => {
    const h = setup({ health: () => Promise.reject(new Error('no spawn')) });
    await h.host.register();
    await expect(h.host.tick()).resolves.toBeUndefined();
    expect(beats(h)).toEqual([]);
  });

  for (const reason of [
    'quit',
    'update',
    'shutdown',
    'signed-out',
    'off',
  ] as const)
    it(`goingAway sends one away heartbeat and stops the heartbeat (${reason})`, async () => {
      const h = setup();
      await h.host.register();
      await h.host.tick();
      await h.host.goingAway(reason);
      expect(beats(h)).toEqual([
        { computerId: ME, health: HEALTH },
        { computerId: ME, health: HEALTH, away: reason },
      ]);
      h.advance(HEARTBEAT_MS * 3);
      await h.host.tick();
      h.openCbs.forEach((cb) => cb());
      await vi.advanceTimersByTimeAsync(0);
      expect(beats(h)).toHaveLength(2);
    });

  it('sleep sends the away heartbeat but keeps the timer; the next beat has no away', async () => {
    const h = setup();
    await h.host.register();
    await h.host.tick();
    await h.host.goingAway('sleep');
    expect(beats(h)[1]).toEqual({
      computerId: ME,
      health: HEALTH,
      away: 'sleep',
    });
    h.advance(HEARTBEAT_MS);
    await h.host.tick();
    expect(beats(h)).toHaveLength(3);
    expect(beats(h)[2]).toEqual({ computerId: ME, health: HEALTH });
  });

  it('goingAway(sleep) restarts the interval: a tick seconds later sends no plain beat', async () => {
    const h = setup();
    await h.host.register();
    await h.host.tick(); // a beat at t0
    h.advance(HEARTBEAT_MS - 5000);
    await h.host.goingAway('sleep');
    // The old interval is due now, but the next plain beat is a full minute away.
    h.advance(10_000);
    await h.host.tick();
    expect(beats(h)).toHaveLength(2);
    expect(beats(h)[1]).toMatchObject({ away: 'sleep' });
    h.advance(HEARTBEAT_MS - 10_000 - 1000);
    await h.host.tick();
    expect(beats(h)).toHaveLength(2);
    h.advance(1000);
    await h.host.tick();
    expect(beats(h)).toHaveLength(3);
    expect(beats(h)[2]).toEqual({ computerId: ME, health: HEALTH });
  });

  it('goingAway uses the last health it sent, without running the checks again', async () => {
    const health = vi.fn(async () => HEALTH);
    const h = setup({ health });
    await h.host.register();
    await h.host.tick();
    expect(health).toHaveBeenCalledTimes(1);
    await h.host.goingAway('quit');
    expect(health).toHaveBeenCalledTimes(1);
  });

  it('a plain beat waiting on health when goingAway(sleep) runs is dropped, never sent after the away beat', async () => {
    let release: (h: ComputerHealth) => void = () => undefined;
    let first = true;
    const health = vi.fn(() => {
      if (!first) return Promise.resolve(HEALTH);
      first = false;
      return new Promise<ComputerHealth>((r) => {
        release = r;
      });
    });
    const h = setup({ health });
    await h.host.register();
    const pending = h.host.tick(); // the beat waits on its health
    await vi.advanceTimersByTimeAsync(0);
    await h.host.goingAway('sleep');
    release(HEALTH);
    await pending;
    await vi.advanceTimersByTimeAsync(0);
    expect(beats(h)).toEqual([
      { computerId: ME, health: unknownHealth(timeZone()), away: 'sleep' },
    ]);
    // The heartbeat keeps going after a sleep: the next due beat is plain.
    h.advance(HEARTBEAT_MS);
    await h.host.tick();
    expect(beats(h)).toHaveLength(2);
    expect(beats(h)[1]).toEqual({ computerId: ME, health: HEALTH });
  });

  it('goingAway before any beat sends unknown health at once, without waiting for the checks', async () => {
    const health = vi.fn(() => new Promise<ComputerHealth>(() => undefined));
    const h = setup({ health });
    await h.host.register();
    await h.host.goingAway('update');
    expect(health).not.toHaveBeenCalled();
    expect(beats(h)).toEqual([
      { computerId: ME, health: unknownHealth(timeZone()), away: 'update' },
    ]);
    expect(beats(h)[0]?.health).toMatchObject({
      checks: { noSleep: 'unknown', fileVault: 'unknown' },
      claude: 'unknown',
    });
  });

  describe('awayWithin (turning Phone access off)', () => {
    const load = async () => {
      vi.doMock('ugly-app/native', () => ({
        native: {},
        taskEntryUrl: () => '',
      }));
      return (await import('../../../client/harness/remote/computerLink'))
        .awayWithin;
    };

    it('sends one off heartbeat, then the heartbeat stays stopped', async () => {
      const awayWithin = await load();
      const h = setup();
      await h.host.register();
      await h.host.tick();
      await awayWithin(h.host, 'off', 1200);
      expect(beats(h)[1]).toEqual({
        computerId: ME,
        health: HEALTH,
        away: 'off',
      });
      h.advance(HEARTBEAT_MS * 3);
      await h.host.tick();
      expect(beats(h)).toHaveLength(2);
    });

    it('a hung post does not hold the switch past the budget', async () => {
      const awayWithin = await load();
      const h = setup();
      await h.host.register();
      vi.mocked(h.link.post).mockImplementationOnce(
        () => new Promise<unknown>(() => undefined),
      );
      let done = false;
      void awayWithin(h.host, 'off', 1200).then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(1199);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(done).toBe(true);
    });

    it('never throws, and does nothing without a host', async () => {
      const awayWithin = await load();
      await expect(awayWithin(null, 'off', 1200)).resolves.toBeUndefined();
      await expect(
        awayWithin(
          { goingAway: () => Promise.reject(new Error('boom')) },
          'off',
          1200,
        ),
      ).resolves.toBeUndefined();
    });
  });

  it('goingAway never throws when the post fails', async () => {
    const h = setup();
    await h.host.register();
    await h.host.tick();
    vi.mocked(h.link.post).mockRejectedValueOnce(new Error('offline'));
    await expect(h.host.goingAway('quit')).resolves.toBeUndefined();
  });
});

it('requests a link upgrade only on a newer client call and rejects stale callers', async () => {
  vi.useFakeTimers();
  try {
    const onNewClient = vi.fn(async () => true);
    const h = setup({ onNewClient });
    await h.call({ uiBuildId: '1000000000000' });
    expect(h.replies().at(-1)).toMatchObject({
      ok: false,
      error: expect.stringContaining('CLIENT_UPGRADE_REQUIRED'),
    });
    expect(onNewClient).not.toHaveBeenCalled();
    await h.call({ uiBuildId: '9999999999999' });
    expect(onNewClient).toHaveBeenCalledWith('9999999999999');
    expect(h.replies().at(-1)).toMatchObject({
      ok: false,
      error: expect.stringContaining('updating'),
    });
  } finally {
    vi.useRealTimers();
  }
});
