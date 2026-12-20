import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRemoteHost,
  LEASE_MS,
  type HostTasks,
  type HostWorkspace,
} from '../../../client/harness/remote/remoteHost';
import type { LinkTransport } from '../../../client/harness/remote/relayLink';
import type { RelayFrame } from '../../../shared/harness/remote';
import type { ProxyEvent, ProxySnapshot } from '../../../shared/harness/types';

const ME = 'mbp-abcd1234';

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
    live?: string[];
    status?: unknown;
    rows?: () => Promise<unknown[]>;
    attach?: () => ProxySnapshot;
    workspace?: Partial<HostWorkspace>;
    /** Real paths for containment checks (identity when absent). */
    links?: Record<string, string>;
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
  };
  const workspace: HostWorkspace = {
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
    ...opts.workspace,
  };
  const links = opts.links ?? {};
  const host = createRemoteHost({
    link,
    computer: () => ({ id: ME, name: 'Work Mac' }),
    tasks,
    workspace,
    realpath: async (p: string) => links[p] ?? p,
    listRows: async () =>
      (opts.rows
        ? await opts.rows()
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
      { sessionId: 's1', method: 'send', payload: { text: 'hi' } },
      {
        sessionId: 's1',
        method: 'answer',
        payload: { approvalId: 'ap1', decision: { behavior: 'allow' } },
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
      { name: 'remoteNotify', input: { computerId: ME, sessionId: 's1' } },
    ]);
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
    // The answer names only the approval; the proxy resolves it with its own full input.
    await h.call({
      method: 'answer',
      sessionId: 's1',
      payload: { approvalId: 'w1', decision: { behavior: 'allow' } },
    });
    expect(h.calls.at(-1)).toEqual({
      sessionId: 's1',
      method: 'answer',
      payload: { approvalId: 'w1', decision: { behavior: 'allow' } },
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
      payload: { approvalId: 'ap1', decision: { behavior: 'allow' } },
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
    expect(h.workspace.newSession).toHaveBeenCalledWith('/w/app');
    expect(lastReply(h)).toMatchObject({
      ok: true,
      result: { sessionId: 'new-0001' },
    });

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
    expect(h.workspace.diff).toHaveBeenCalledWith('/w', 's1', {
      kind: 'session',
    });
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
    expect(h.workspace.repos).toHaveBeenLastCalledWith('/w', ['/w/a.ts']);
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
    expect(h.workspace.repos).toHaveBeenCalledWith('/w', [
      '/w/a.ts',
      '/w/src/b.ts',
    ]);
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
    expect(h.workspace.repos).toHaveBeenCalledWith('/w', []);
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
        claudePath: '/bin/claude',
        origin: 'https://code.ugly.bot',
      });
    } finally {
      vi.doUnmock('../../../client/studio/panels/gitCommit');
      vi.doUnmock('../../../client/studio/agent/claudeCliDetect');
      vi.doUnmock('../../../client/harness/proxy/proxyClient');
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

describe('remoteRows', () => {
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
      },
      {
        sessionId: 'c',
        title: 'c',
        repo: 'c-repo',
        lastActive: 2,
        status: 'working',
        pending: 0,
      },
      {
        sessionId: 'a',
        title: 'a',
        repo: 'a-repo',
        lastActive: 1,
        status: 'not_running',
        pending: 0,
      },
    ]);
  });
});
