import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('ugly-app/native', () => ({
  native: {
    task: {
      ensure: vi.fn(),
      enum: vi.fn(),
      call: vi.fn(),
      listen: vi.fn(),
      stop: vi.fn(),
    },
  },
  // Like the real one: an explicit origin wins; 'https://app' stands for the page's location.
  taskEntryUrl: (name: string, buildId: string, origin?: string) =>
    `${origin ?? 'https://app'}/${buildId}/tasks/${name}.js`,
}));
vi.mock('../../../shared/TaskBuilds.json', () => ({
  default: { 'harness-proxy': { id: 'b123' } },
}));

import { native } from 'ugly-app/native';
import {
  applyProxyEvent,
  CODEX_STATUS_TRIES,
  CODEX_TASK_UNANSWERED,
  findLiveCodexTask,
  findLiveCodexTaskIn,
  liveProxyStatuses,
  openProxy,
  proxyTaskId,
} from '../../../client/harness/proxy/proxyClient';
import type { ProxySnapshot } from '../../../shared/harness/types';

const task = native.task as unknown as Record<
  'ensure' | 'enum' | 'call' | 'listen' | 'stop',
  ReturnType<typeof vi.fn>
>;

function snap(over: Partial<ProxySnapshot> = {}): ProxySnapshot {
  return {
    sessionId: 's',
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

beforeEach(() => {
  for (const f of Object.values(task)) f.mockReset();
});

describe('applyProxyEvent', () => {
  it('keeps, replaces and clears the not-applied model note from meta', () => {
    let s = snap();
    s = applyProxyEvent(s, {
      type: 'meta',
      slashCommands: [],
      model: 'claude-opus-4-7',
      modelPending: 'Restart the session to use it.',
    });
    expect(s.modelPending).toBe('Restart the session to use it.');
    s = applyProxyEvent(s, { type: 'meta', slashCommands: [], model: 'x' });
    expect(s.modelPending).toBe('Restart the session to use it.');
    s = applyProxyEvent(s, {
      type: 'meta',
      slashCommands: [],
      model: 'claude-opus-5-5',
      modelPending: null,
    });
    expect(s.modelPending).toBeUndefined();
  });
  it('upserts items by id keeping order', () => {
    let s = snap();
    s = applyProxyEvent(s, {
      type: 'items',
      items: [
        { kind: 'user', id: 'a', turn: 1, text: 'x' },
        { kind: 'assistant', id: 'b', turn: 1, text: 'y' },
      ],
    });
    s = applyProxyEvent(s, {
      type: 'items',
      items: [
        { kind: 'assistant', id: 'b', turn: 1, text: 'yy' },
        { kind: 'assistant', id: 'c', turn: 1, text: 'z' },
      ],
    });
    expect(s.items.map((i) => i.id)).toEqual(['a', 'b', 'c']);
    expect(s.items[1]).toMatchObject({ text: 'yy' });
    expect(s.turn).toBe(1);
  });
  it('ignores subItems without sub-agent cards (they belong to a sub-agent view)', () => {
    const s = snap();
    expect(
      applyProxyEvent(s, {
        type: 'subItems',
        toolUseId: 'T1',
        items: [{ kind: 'user', id: 'q', turn: 1, text: 'x' }],
      }),
    ).toBe(s);
  });
  it('subItems with sub-agent cards update nestedAgents (and nothing else)', () => {
    const nested = {
      kind: 'subagent' as const,
      id: 'T2',
      turn: 0,
      description: 'Inner',
      prompt: 'p',
      background: false,
      status: 'running' as const,
      toolUses: 0,
    };
    let s = applyProxyEvent(snap(), {
      type: 'subItems',
      toolUseId: 'T1',
      items: [nested, { kind: 'user', id: 'q', turn: 1, text: 'x' }],
    });
    expect(s.nestedAgents).toEqual([nested]);
    expect(s.items).toEqual([]);
    s = applyProxyEvent(s, {
      type: 'subItems',
      toolUseId: 'T1',
      items: [{ ...nested, status: 'done' }],
    });
    expect(s.nestedAgents).toEqual([{ ...nested, status: 'done' }]);
  });
  it('pending replaces', () => {
    const p = {
      id: '1',
      toolName: 'Bash',
      input: {},
      askedAt: 1,
      canAlwaysAllow: false,
    };
    let s = applyProxyEvent(snap(), { type: 'pending', pending: [p] });
    expect(s.pending).toHaveLength(1);
    s = applyProxyEvent(s, { type: 'pending', pending: [] });
    expect(s.pending).toEqual([]);
  });
  it('usage merges', () => {
    let s = applyProxyEvent(snap(), {
      type: 'usage',
      usage: { contextPct: 10 },
    });
    s = applyProxyEvent(s, { type: 'usage', usage: { weekPct: 5 } });
    expect(s.usage).toEqual({ contextPct: 10, weekPct: 5 });
  });
  it("streaming '' clears", () => {
    let s = applyProxyEvent(snap(), { type: 'streaming', text: 'abc' });
    expect(s.streamingText).toBe('abc');
    s = applyProxyEvent(s, { type: 'streaming', text: '' });
    expect(s.streamingText).toBe('');
  });
  it('queued and warning fold in; a state event replaces the error', () => {
    let s = applyProxyEvent(snap(), { type: 'queued', queued: ['b'] });
    expect(s.queued).toEqual(['b']);
    s = applyProxyEvent(s, { type: 'warning', text: 'w' });
    expect(s.warning).toBe('w');
    s = applyProxyEvent(s, { type: 'state', state: 'error', error: 'x' });
    expect(s.error).toBe('x');
    s = applyProxyEvent(s, { type: 'state', state: 'idle' });
    expect(s.error).toBeUndefined();
  });
});

describe('openProxy', () => {
  it('calls task.ensure with the stable id and entry, then waits for running', async () => {
    const order: string[] = [];
    task.ensure.mockImplementation(async () => {
      order.push('ensure');
      return { handle: {}, reused: false };
    });
    task.enum.mockImplementation(async () => {
      order.push('enum');
      return [{ id: 'harness:claude:s1', status: 'running' }];
    });
    const h = await openProxy({
      sessionId: 's1',
      cwd: '/r',
      resume: false,
      cliPath: '/bin/claude',
    });
    expect(h.id).toBe(proxyTaskId('claude', 's1'));
    expect(task.ensure).toHaveBeenCalledWith({
      id: 'harness:claude:s1',
      entry: 'https://app/b123/tasks/harness-proxy.js',
      kind: 'harness-proxy',
      params: {
        sessionId: 's1',
        cwd: '/r',
        resume: false,
        harness: 'claude',
        cliPath: '/bin/claude',
        claudePath: '/bin/claude',
      },
    });
    expect(order).toEqual(['ensure', 'enum']);
  });

  it('inside a task (no location) the entry uses the origin it was given', async () => {
    expect(typeof location).toBe('undefined');
    task.ensure.mockResolvedValue({ handle: {}, reused: false });
    task.enum.mockResolvedValue([
      { id: 'harness:claude:s1', status: 'running' },
    ]);
    await openProxy({
      sessionId: 's1',
      cwd: '/r',
      resume: false,
      cliPath: '/c',
      origin: 'https://code.ugly.bot',
    });
    expect(task.ensure).toHaveBeenCalledWith(
      expect.objectContaining({
        entry: 'https://code.ugly.bot/b123/tasks/harness-proxy.js',
      }),
    );
  });

  it('on a page the entry stays on the page origin', async () => {
    vi.stubGlobal('location', { origin: 'https://app' });
    try {
      task.ensure.mockResolvedValue({ handle: {}, reused: false });
      task.enum.mockResolvedValue([
        { id: 'harness:claude:s1', status: 'running' },
      ]);
      await openProxy({
        sessionId: 's1',
        cwd: '/r',
        resume: false,
        cliPath: '/c',
        origin: 'https://elsewhere.example',
      });
      expect(task.ensure).toHaveBeenCalledWith(
        expect.objectContaining({
          entry: 'https://app/b123/tasks/harness-proxy.js',
        }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a proxy parked in error is stopped and started fresh, never reused', async () => {
    task.ensure.mockResolvedValue({ handle: {}, reused: true });
    task.enum.mockResolvedValue([
      { id: 'harness:claude:s1', status: 'running' },
    ]);
    task.call.mockResolvedValueOnce({ state: 'error', pending: 0 });
    task.stop.mockResolvedValue({ stopped: true });
    await openProxy({
      sessionId: 's1',
      cwd: '/r',
      resume: true,
      cliPath: '/c',
    });
    expect(task.stop).toHaveBeenCalledWith('harness:claude:s1');
    expect(task.ensure).toHaveBeenCalledTimes(2);
  });

  it('a live proxy is reused without a restart', async () => {
    task.ensure.mockResolvedValue({ handle: {}, reused: true });
    task.enum.mockResolvedValue([
      { id: 'harness:claude:s1', status: 'running' },
    ]);
    task.call.mockResolvedValueOnce({ state: 'idle', pending: 0 });
    await openProxy({
      sessionId: 's1',
      cwd: '/r',
      resume: true,
      cliPath: '/c',
    });
    expect(task.stop).not.toHaveBeenCalled();
    expect(task.ensure).toHaveBeenCalledTimes(1);
  });

  it('probes the native listener independently of a successful ping and cleans up the timer', async () => {
    vi.useFakeTimers();
    try {
      task.ensure.mockResolvedValue({ handle: {}, reused: true });
      task.enum.mockResolvedValue([
        { id: 'harness:claude:s1', status: 'running' },
      ]);
      task.call.mockResolvedValue({ state: 'idle', pending: 0 });
      let listener: ((event: string, data: unknown) => void) | undefined;
      task.listen.mockImplementation((_id: string, cb: typeof listener) => {
        listener = cb;
        return () => undefined;
      });
      const h = await openProxy({
        sessionId: 's1',
        cwd: '/r',
        resume: true,
        cliPath: '/c',
      });
      const silent = vi.fn();
      const off = h.onEvent(() => undefined, silent);
      const viewer = { viewerId: 'v', visible: true };
      let deliver = true;
      task.call.mockImplementation(
        (_id: string, _method: string, p: { probe: string }) => {
          if (deliver) listener?.('proxy-probe', p.probe);
          return Promise.resolve({
            ok: true,
            probe: p.probe,
            cursor: { run: 'one', seq: 3 },
          });
        },
      );
      await h.ping(viewer);
      await vi.advanceTimersByTimeAsync(4000);
      expect(silent).not.toHaveBeenCalled();
      deliver = false;
      await h.ping(viewer);
      await vi.advanceTimersByTimeAsync(4000);
      expect(silent).toHaveBeenCalledTimes(1);
      await h.ping(viewer);
      off();
      await vi.advanceTimersByTimeAsync(4000);
      expect(silent).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('malformed task event is dropped and logged, not thrown', async () => {
    task.ensure.mockResolvedValue({ handle: {}, reused: true });
    task.enum.mockResolvedValue([
      { id: 'harness:claude:s1', status: 'running' },
    ]);
    let listener: ((e: string, d: unknown) => void) | undefined;
    task.listen.mockImplementation(
      (_id: string, cb: (e: string, d: unknown) => void) => {
        listener = cb;
        return () => undefined;
      },
    );
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const h = await openProxy({
      sessionId: 's1',
      cwd: '/r',
      resume: true,
      cliPath: '/c',
    });
    const got: unknown[] = [];
    h.onEvent((e) => got.push(e));
    expect(() => listener?.('proxy', { type: 'nope' })).not.toThrow();
    listener?.('other', { type: 'streaming', text: 'x' });
    listener?.('proxy', { type: 'streaming', text: 'ok' });
    expect(got).toEqual([{ type: 'streaming', text: 'ok' }]);
    expect(err).toHaveBeenCalledTimes(1);
    err.mockRestore();
  });
});

describe('liveProxyStatuses', () => {
  it('lists running harness tasks and skips ones whose status errors', async () => {
    task.enum.mockResolvedValue([
      { id: 'harness:claude:a', status: 'running' },
      { id: 'harness:claude:b', status: 'running' },
      { id: 'harness:claude:c', status: 'exited' },
      { id: 'coding:z', status: 'running' },
    ]);
    task.call.mockImplementation(async (id: string) => {
      if (id.endsWith(':b')) throw new Error('boom');
      return { state: 'needs_you', pending: 2 };
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await liveProxyStatuses()).toEqual([
      { sessionId: 'a', harness: 'claude', state: 'needs_you', pending: 2 },
    ]);
    warn.mockRestore();
  });

  it('skips a task whose status() never answers (1500 ms timeout)', async () => {
    vi.useFakeTimers();
    try {
      task.enum.mockResolvedValue([
        { id: 'harness:claude:slow', status: 'running' },
        { id: 'harness:claude:fast', status: 'running' },
      ]);
      task.call.mockImplementation((id: string) =>
        id.endsWith(':slow')
          ? new Promise(() => undefined)
          : Promise.resolve({ state: 'idle', pending: 0 }),
      );
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const p = liveProxyStatuses();
      await vi.advanceTimersByTimeAsync(1600);
      expect(await p).toEqual([
        { sessionId: 'fast', harness: 'claude', state: 'idle', pending: 0 },
      ]);
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Codex tasks', () => {
  it('a new Codex session starts harness:codex:<pageId> with the codex cliPath only', async () => {
    task.enum
      .mockResolvedValueOnce([])
      .mockResolvedValue([{ id: 'harness:codex:page1', status: 'running' }]);
    task.ensure.mockResolvedValue({ handle: {}, reused: false });
    task.call.mockResolvedValue({ state: 'starting', pending: 0 });
    const h = await openProxy({
      sessionId: 'page1',
      cwd: '/r',
      resume: false,
      harness: 'codex',
      cliPath: '/opt/codex',
    });
    expect(h.id).toBe('harness:codex:page1');
    expect(task.ensure).toHaveBeenCalledWith({
      id: 'harness:codex:page1',
      entry: 'https://app/b123/tasks/harness-proxy.js',
      kind: 'harness-proxy',
      params: {
        sessionId: 'page1',
        cwd: '/r',
        resume: false,
        harness: 'codex',
        cliPath: '/opt/codex',
      },
    });
  });

  it('reopening the thread id reaches the page-id task that started it, no second app-server', async () => {
    task.enum.mockResolvedValue([
      {
        id: 'harness:codex:page1',
        status: 'running',
        params: { sessionId: 'page1', resume: false },
      },
      {
        id: 'harness:codex:page2',
        status: 'running',
        params: { sessionId: 'page2', resume: false },
      },
      {
        id: 'harness:codex:thr9',
        status: 'running',
        params: { sessionId: 'thr9', resume: true },
      },
    ]);
    task.call.mockImplementation(async (id: string) =>
      id === 'harness:codex:page2'
        ? { state: 'idle', pending: 0, sessionId: 'thr1' }
        : { state: 'idle', pending: 0, sessionId: 'other' },
    );
    task.ensure.mockResolvedValue({ handle: {}, reused: true });
    const h = await openProxy({
      sessionId: 'thr1',
      cwd: '/r',
      resume: true,
      harness: 'codex',
      cliPath: '/opt/codex',
    });
    expect(h.id).toBe('harness:codex:page2');
    expect(task.ensure).not.toHaveBeenCalled();
    // A resumed task is named by its thread: never asked.
    expect(task.call).not.toHaveBeenCalledWith('harness:codex:thr9', 'status');
  });

  it('reuses a live Codex task across deploys even if Studio omits params', async () => {
    task.enum.mockResolvedValue([
      { id: 'harness:codex:page', status: 'running', entry: 'old-build' },
    ]);
    task.call.mockResolvedValue({
      state: 'running',
      pending: 0,
      sessionId: 'thr1',
    });
    const h = await openProxy({
      sessionId: 'thr1',
      cwd: '/r',
      resume: true,
      harness: 'codex',
      cliPath: '/opt/codex',
    });
    expect(h.id).toBe('harness:codex:page');
    expect(task.ensure).not.toHaveBeenCalled();
    expect(task.stop).not.toHaveBeenCalled();
  });

  it('findLiveCodexTask prefers the task named by the thread id', async () => {
    task.enum.mockResolvedValue([
      {
        id: 'harness:codex:page1',
        status: 'running',
        params: { resume: false },
      },
      { id: 'harness:codex:thr1', status: 'running', params: { resume: true } },
    ]);
    expect(await findLiveCodexTask('thr1')).toBe('harness:codex:thr1');
    expect(task.call).not.toHaveBeenCalled();
  });

  it('findLiveCodexTask is null when no live task runs the thread', async () => {
    task.enum.mockResolvedValue([
      {
        id: 'harness:codex:page1',
        status: 'exited',
        params: { resume: false },
      },
      { id: 'harness:claude:thr1', status: 'running' },
    ]);
    expect(await findLiveCodexTask('thr1')).toBeNull();
  });

  it('findLiveCodexTask asks a new-session task again when its status fails', async () => {
    const enumT = vi.fn(async () => [
      {
        id: 'harness:codex:page1',
        status: 'running',
        params: { resume: false },
      },
    ]);
    let asks = 0;
    const call = vi.fn(async () => {
      asks++;
      if (asks === 1) throw new Error('timed out after 1500 ms');
      return { state: 'idle', pending: 0, sessionId: 'thr1' };
    });
    const sleep = vi.fn(async () => undefined);
    expect(
      await findLiveCodexTaskIn({ enum: enumT, call }, 'thr1', sleep),
    ).toBe('harness:codex:page1');
    expect(call).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('findLiveCodexTask fails rather than guess when a new-session task never answers', async () => {
    const enumT = vi.fn(async () => [
      {
        id: 'harness:codex:page1',
        status: 'running',
        params: { resume: false },
      },
    ]);
    const call = vi.fn(async () => {
      throw new Error('timed out after 1500 ms');
    });
    const sleep = vi.fn(async () => undefined);
    await expect(
      findLiveCodexTaskIn({ enum: enumT, call }, 'thr1', sleep),
    ).rejects.toThrow(CODEX_TASK_UNANSWERED);
    expect(call).toHaveBeenCalledTimes(CODEX_STATUS_TRIES);
  });

  it('findLiveCodexTask is null once the silent new-session task has exited', async () => {
    const enumT = vi
      .fn()
      .mockResolvedValueOnce([
        {
          id: 'harness:codex:page1',
          status: 'running',
          params: { resume: false },
        },
      ])
      .mockResolvedValue([
        {
          id: 'harness:codex:page1',
          status: 'exited',
          params: { resume: false },
        },
      ]);
    const call = vi.fn(async () => {
      throw new Error('start failed');
    });
    expect(
      await findLiveCodexTaskIn(
        { enum: enumT, call },
        'thr1',
        async () => undefined,
      ),
    ).toBeNull();
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('openProxy never starts a resume task while a new-session task cannot answer', async () => {
    task.enum.mockResolvedValue([
      {
        id: 'harness:codex:page1',
        status: 'running',
        params: { resume: false },
      },
    ]);
    task.call.mockRejectedValue(new Error('timed out after 1500 ms'));
    await expect(
      openProxy({
        sessionId: 'thr1',
        cwd: '/r',
        resume: true,
        harness: 'codex',
        cliPath: '/opt/codex',
      }),
    ).rejects.toThrow(CODEX_TASK_UNANSWERED);
    expect(task.ensure).not.toHaveBeenCalled();
  }, 15_000);

  it('a page-id task in error is stopped and the thread resumes under its own id', async () => {
    task.enum.mockResolvedValue([
      {
        id: 'harness:codex:page1',
        status: 'running',
        params: { resume: false },
      },
      { id: 'harness:codex:thr1', status: 'running' },
    ]);
    task.call.mockResolvedValue({
      state: 'error',
      pending: 0,
      sessionId: 'thr1',
    });
    task.ensure.mockResolvedValue({ handle: {}, reused: true });
    task.stop.mockResolvedValue({ stopped: true });
    // Only the page task exists at first.
    task.enum.mockResolvedValueOnce([
      {
        id: 'harness:codex:page1',
        status: 'running',
        params: { resume: false },
      },
    ]);
    const h = await openProxy({
      sessionId: 'thr1',
      cwd: '/r',
      resume: true,
      harness: 'codex',
      cliPath: '/opt/codex',
    });
    expect(task.stop).toHaveBeenCalledWith('harness:codex:page1');
    expect(task.ensure).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'harness:codex:thr1' }),
    );
    expect(h.id).toBe('harness:codex:thr1');
  });

  it('liveProxyStatuses names a Codex task by the thread its status reports', async () => {
    task.enum.mockResolvedValue([
      { id: 'harness:codex:page1', status: 'running' },
      { id: 'harness:codex:thr2', status: 'running' },
    ]);
    task.call.mockImplementation(async (id: string) =>
      id.endsWith('page1')
        ? { state: 'running', pending: 0, sessionId: 'thr1' }
        : { state: 'idle', pending: 0 },
    );
    expect(await liveProxyStatuses()).toEqual([
      { sessionId: 'thr1', harness: 'codex', state: 'running', pending: 0 },
      { sessionId: 'thr2', harness: 'codex', state: 'idle', pending: 0 },
    ]);
  });

  it('meta can carry the thread id into the snapshot', () => {
    const s = applyProxyEvent(snap({ sessionId: 'page1' }), {
      type: 'meta',
      slashCommands: [],
      model: 'gpt-5',
      sessionId: 'thr1',
    });
    expect(s.sessionId).toBe('thr1');
  });
});
