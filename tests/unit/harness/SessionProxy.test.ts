import type {
  Options,
  PermissionResult,
  SDKMessage,
  SDKUserMessage,
  SessionMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it, vi } from 'vitest';
import {
  IDLE_STOP_MS,
  SessionProxy,
  SUBAGENT_IDLE_CEILING_MS,
  type ProxyDeps,
  type QueryLike,
} from '../../../client/harness/proxy/SessionProxy';
import {
  ASSET_BUDGET_TOOL,
  assetToolName,
  isAutoAllowedAssetTool,
} from '../../../shared/harness/assets';
import {
  BudgetCapSchema,
  ProxySnapshotSchema,
} from '../../../shared/harness/schemas';
import type {
  AssetSpendView,
  PendingChoice,
  ProxyEvent,
  ProxyState,
} from '../../../shared/harness/types';
import type { SessionChoice } from '../../../shared/harness/sessionChoice';

type CanUse = NonNullable<Options['canUseTool']>;

function sdk(m: Record<string, unknown>): SDKMessage {
  return {
    session_id: 's',
    uuid: 'u-' + Math.random().toString(36).slice(2),
    ...m,
  } as unknown as SDKMessage;
}
const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise<void>((r) => setTimeout(r, 0));
};
const result = (extra: Record<string, unknown> = {}) =>
  sdk({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'ok',
    ...extra,
  });

function harness(
  opts: {
    snapshot?: (t: number) => Promise<boolean | void>;
    snapshotEnd?: (t: number) => Promise<string[] | null>;
    resume?: boolean;
    history?: SessionMessage[] | (() => Promise<SessionMessage[]>);
    maxSnap?: number;
    historyTurnEnds?: () => Promise<{ turn: number; paths: string[] }[]>;
    ctx?: () => Promise<unknown>;
    choice?: SessionChoice;
    applyFlagSettings?: (s: unknown) => Promise<void>;
    getSettings?: () => Promise<unknown>;
    claudePath?: string;
  } = {},
) {
  let clock = 1000;
  const order: string[] = [];
  const events: ProxyEvent[] = [];
  const taskSnaps: { state: ProxyState; pending: number }[] = [];
  const prompts: SDKUserMessage[] = [];
  let options: Options | undefined;
  const queue: SDKMessage[] = [];
  let wake: (() => void) | undefined;
  let fail: Error | undefined;
  let ended = false;
  const query: QueryLike = {
    interrupt: vi.fn(async () => undefined),
    setModel: vi.fn(async () => undefined),
    applyFlagSettings: vi.fn(opts.applyFlagSettings ?? (async () => undefined)),
    ...(opts.getSettings ? { getSettings: opts.getSettings } : {}),
    supportedModels: vi.fn(async () => [
      {
        value: 'default',
        displayName: 'Default (recommended)',
        description: 'Opus 5.5',
        resolvedModel: 'claude-opus-5-5',
        supportsEffort: true,
        supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      { value: 'haiku', displayName: 'Haiku', description: 'Fast' },
    ]),
    getContextUsage: (opts.ctx ??
      (async () => ({ percentage: 42 }))) as QueryLike['getContextUsage'],
    [Symbol.asyncIterator]() {
      return {
        async next(): Promise<IteratorResult<SDKMessage>> {
          for (;;) {
            if (fail) throw fail;
            const m = queue.shift();
            if (m) return { value: m, done: false };
            if (ended) return { value: undefined, done: true };
            await new Promise<void>((r) => (wake = r));
          }
        },
      };
    },
  };
  const deps: ProxyDeps = {
    startQuery(prompt, o) {
      options = o;
      void (async () => {
        for await (const m of prompt) {
          order.push('push');
          prompts.push(m);
        }
      })();
      return query;
    },
    loadHistory: vi.fn(async () =>
      typeof opts.history === 'function'
        ? opts.history()
        : (opts.history ?? []),
    ),
    maxSnapshotTurn: vi.fn(async () => opts.maxSnap ?? 0),
    ...(opts.historyTurnEnds ? { historyTurnEnds: opts.historyTurnEnds } : {}),
    snapshot: vi.fn(async (t: number) => {
      const r = await opts.snapshot?.(t);
      order.push(`snapshot:${t}`);
      return r !== false;
    }),
    snapshotEnd: vi.fn(async (t: number) => {
      order.push(`end:${t}`);
      return opts.snapshotEnd ? opts.snapshotEnd(t) : null;
    }),
    restore: vi.fn(async () => ({
      recoveryRef: 'refs/ugly-code/sid/recovery-1',
      restored: [],
      deleted: [],
      skipped: [],
    })),
    undoPreview: vi.fn(async (turn: number) => ({
      turn,
      files: [],
      skipped: [],
    })),
    listRecoveries: vi.fn(async () => []),
    restoreRecovery: vi.fn(async () => ({
      recoveryRef: 'r2',
      restored: [],
      deleted: [],
      skipped: [],
    })),
    emit: (e) => events.push(e),
    setTaskSnapshot: (s) => taskSnaps.push({ ...s }),
    now: () => clock,
    saveChoice: vi.fn(async () => undefined),
  };
  const proxy = new SessionProxy(
    {
      sessionId: 'sid',
      cwd: '/w',
      resume: opts.resume ?? false,
      claudePath: opts.claudePath ?? '/bin/claude',
      ...(opts.choice ? { choice: opts.choice } : {}),
    },
    deps,
  );
  return {
    proxy,
    deps,
    events,
    taskSnaps,
    prompts,
    order,
    query,
    advance(ms: number) {
      clock += ms;
    },
    options: () => options as Options,
    canUse: () => (options as Options).canUseTool as CanUse,
    feed(m: SDKMessage) {
      queue.push(m);
      wake?.();
    },
    throwNow(e: Error) {
      fail = e;
      wake?.();
    },
    endNow() {
      ended = true;
      wake?.();
    },
  };
}

const sig = () => new AbortController().signal;

describe('SessionProxy', () => {
  it('honors confirmed full access for ordinary Bash calls but still asks for explicit rules and questions', async () => {
    const h = harness();
    h.query.setPermissionMode = vi.fn(async () => ({
      mode: 'bypassPermissions' as const,
    }));
    await h.proxy.start();
    await h.proxy.changePermission('bypassPermissions');
    await h.proxy.send('work');
    const input = { command: 'git status' };
    await expect(
      h.canUse()('Bash', input, { signal: sig(), toolUseID: 'normal' }),
    ).resolves.toMatchObject({ behavior: 'allow', updatedInput: input });
    const forced = h.canUse()('Bash', input, {
      signal: sig(),
      toolUseID: 'forced',
      matchedAskRule: { source: 'user', toolName: 'Bash' },
    });
    const question = h.canUse()(
      'AskUserQuestion',
      {},
      { signal: sig(), toolUseID: 'question' },
    );
    expect(h.proxy.attach().pending.map((p) => p.id)).toEqual([
      'forced',
      'question',
    ]);
    for (const id of ['forced', 'question'])
      h.proxy.answer(id, { behavior: 'deny', message: 'skip' });
    await Promise.all([forced, question]);
  });

  it('only changes permissions on request and reports the mode Claude actually accepted', async () => {
    const h = harness();
    h.query.setPermissionMode = vi.fn(async () => ({
      mode: 'acceptEdits' as const,
    }));
    await h.proxy.start();
    expect(h.options().permissionMode).toBeUndefined();
    expect(h.options().allowDangerouslySkipPermissions).toBe(true);
    expect(h.query.setPermissionMode).not.toHaveBeenCalled();
    await h.proxy.changePermission('acceptEdits');
    expect(h.proxy.attach().claudePermission).toBe('acceptEdits');
    await expect(h.proxy.changePermission('bypassPermissions')).rejects.toThrow(
      /different permission/,
    );
    expect(h.proxy.attach().claudePermission).toBe('acceptEdits');
    await h.proxy.send('hello');
    await expect(h.proxy.changePermission('plan')).rejects.toThrow(/finish/);
  });

  it('resume loads history into the snapshot before the first send', async () => {
    const history = [
      {
        type: 'user',
        uuid: 'h1',
        session_id: 's',
        parent_tool_use_id: null,
        parent_agent_id: null,
        message: { role: 'user', content: 'old question' },
      },
      {
        type: 'assistant',
        uuid: 'h2',
        session_id: 's',
        parent_tool_use_id: null,
        parent_agent_id: null,
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'old answer' }],
        },
      },
    ] as unknown as SessionMessage[];
    const h = harness({ resume: true, history });
    await h.proxy.start();
    const snap = h.proxy.attach();
    expect(snap.items.map((i) => i.kind)).toEqual(['user', 'assistant']);
    expect(snap.turn).toBe(1);
    expect(h.options().resume).toBe('sid');
    expect(h.options().sessionId).toBeUndefined();
    expect(h.options().settingSources).toEqual(['user', 'project', 'local']);
    expect(h.options().pathToClaudeCodeExecutable).toBe('/bin/claude');
  });

  it('resume does not count a sub-agent left running in the old process', async () => {
    const base = { session_id: 's', parent_tool_use_id: null };
    const history = [
      {
        ...base,
        type: 'user',
        uuid: 'h1',
        message: { role: 'user', content: 'go' },
      },
      {
        ...base,
        type: 'assistant',
        uuid: 'h2',
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'toolu_bg',
              name: 'Agent',
              input: {
                description: 'Dig',
                prompt: 'dig',
                run_in_background: true,
              },
            },
          ],
        },
      },
    ] as unknown as SessionMessage[];
    const h = harness({ resume: true, history });
    await h.proxy.start();
    const card = h.proxy.attach().items.find((i) => i.kind === 'subagent');
    expect(card).toMatchObject({ status: 'stopped' });
    // When it ended is unknown: no made-up run time.
    expect(card).not.toHaveProperty('endedAt');
    expect(h.proxy.status().agents).toBe(0);
  });

  it('never starts the SDK with a bare CLI name', async () => {
    for (const bad of ['claude', 'bin/claude', 'C:\\npm\\claude.cmd']) {
      const h = harness({ claudePath: bad });
      await expect(h.proxy.start()).rejects.toThrow(/full path/);
      expect(h.options()).toBeUndefined();
    }
    const ok = harness({ claudePath: 'C:\\Users\\a\\.local\\bin\\claude.exe' });
    await ok.proxy.start();
    expect(ok.options().pathToClaudeCodeExecutable).toBe(
      'C:\\Users\\a\\.local\\bin\\claude.exe',
    );
  });

  it('publishes Claude suggestions after a result and drops stale suggestions during the next turn', async () => {
    const h = harness();
    await h.proxy.start();
    expect(h.options().promptSuggestions).toBe(true);
    await h.proxy.send('hello');
    h.feed(result());
    h.feed(sdk({ type: 'prompt_suggestion', suggestion: 'Run tests' }));
    await flush();
    expect(h.proxy.attach().promptSuggestion).toBe('Run tests');
    expect(h.events).toContainEqual({ type: 'suggestion', text: 'Run tests' });
    await h.proxy.send('another');
    h.feed(sdk({ type: 'prompt_suggestion', suggestion: 'stale' }));
    await flush();
    expect(h.proxy.attach().promptSuggestion).toBeUndefined();
    expect(h.events).toContainEqual({ type: 'suggestion', text: '' });
  });

  it('send snapshots turn n+1 before the message reaches the query', async () => {
    const h = harness();
    await h.proxy.start();
    expect(h.options().sessionId).toBe('sid');
    await h.proxy.send('hello');
    await flush();
    expect(h.order).toEqual(['snapshot:1', 'push']);
    expect(h.prompts).toHaveLength(1);
    const snap = h.proxy.attach();
    expect(snap.turn).toBe(1);
    expect(snap.items[0]).toMatchObject({
      kind: 'user',
      text: 'hello',
      turn: 1,
    });
  });

  it('an echoed user message with the same uuid does not double-bump the turn', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('hello');
    await flush();
    const echoed = h.prompts[0] as SDKUserMessage;
    h.feed(
      sdk({
        type: 'user',
        uuid: echoed.uuid,
        message: echoed.message,
        parent_tool_use_id: null,
      }),
    );
    await flush();
    const snap = h.proxy.attach();
    expect(snap.turn).toBe(1);
    expect(snap.items.filter((i) => i.kind === 'user')).toHaveLength(1);
  });

  it('keeps a pending approval across detach and reattach', async () => {
    const h = harness();
    await h.proxy.start();
    const p = h.canUse()(
      'Bash',
      { command: 'ls' },
      { signal: sig(), toolUseID: 't1', suggestions: [] },
    );
    expect(h.proxy.attach().pending).toHaveLength(1);
    expect(h.proxy.attach().pending[0]).toMatchObject({
      id: 't1',
      toolName: 'Bash',
      canAlwaysAllow: false,
      askedAt: 1000,
    });
    expect(h.proxy.attach().state).toBe('needs_you');
    expect(h.proxy.answer('t1', { behavior: 'allow' })).toEqual({ ok: true });
    const r = await p;
    expect(r.behavior).toBe('allow');
    expect(h.proxy.attach().pending).toHaveLength(0);
    expect(h.proxy.attach().state).toBe('running');
  });

  it('first answer wins', async () => {
    const h = harness();
    await h.proxy.start();
    const p = h.canUse()('Bash', {}, { signal: sig(), toolUseID: 't1' });
    expect(h.proxy.answer('t1', { behavior: 'deny', message: 'no' })).toEqual({
      ok: true,
    });
    expect(h.proxy.answer('t1', { behavior: 'allow' })).toEqual({ ok: false });
    expect(((await p) as PermissionResult).behavior).toBe('deny');
  });

  it('deny passes message through', async () => {
    const h = harness();
    await h.proxy.start();
    const p = h.canUse()('Bash', {}, { signal: sig(), toolUseID: 't1' });
    h.proxy.answer('t1', { behavior: 'deny', message: 'not today' });
    expect(await p).toMatchObject({ behavior: 'deny', message: 'not today' });
  });

  it('always allow returns updatedPermissions from suggestions', async () => {
    const h = harness();
    await h.proxy.start();
    const suggestions = [
      {
        type: 'addRules',
        rules: [{ toolName: 'Bash' }],
        behavior: 'allow',
        destination: 'session',
      },
    ] as never;
    const input = { command: 'ls' };
    const p = h.canUse()('Bash', input, {
      signal: sig(),
      toolUseID: 't1',
      suggestions,
    });
    expect(h.proxy.attach().pending[0]?.canAlwaysAllow).toBe(true);
    h.proxy.answer('t1', { behavior: 'allow', always: true });
    expect(await p).toEqual({
      behavior: 'allow',
      updatedInput: input,
      updatedPermissions: suggestions,
    });
  });

  it('aborting while pending denies with Cancelled and clears the approval', async () => {
    const h = harness();
    await h.proxy.start();
    const ac = new AbortController();
    const p = h.canUse()('Bash', {}, { signal: ac.signal, toolUseID: 't1' });
    expect(h.proxy.attach().state).toBe('needs_you');
    ac.abort();
    expect(await p).toMatchObject({ behavior: 'deny', message: 'Cancelled' });
    expect(h.proxy.attach().pending).toHaveLength(0);
    expect(h.proxy.answer('t1', { behavior: 'allow' })).toEqual({ ok: false });
    expect(h.events.filter((e) => e.type === 'pending')).toHaveLength(2);
  });

  it('state goes running on send, idle on result, error when the iterator throws', async () => {
    const h = harness();
    await h.proxy.start();
    expect(h.proxy.attach().state).toBe('idle');
    await h.proxy.send('go');
    expect(h.proxy.attach().state).toBe('running');
    h.feed(
      sdk({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'ok',
        total_cost_usd: 0.01,
      }),
    );
    await flush();
    expect(h.proxy.attach().state).toBe('idle');
    h.throwNow(new Error('boom'));
    await flush();
    const snap = h.proxy.attach();
    expect(snap.state).toBe('error');
    expect(snap.error).toContain('boom');
    expect(h.events).toContainEqual({
      type: 'state',
      state: 'error',
      error: 'boom',
    });
    await expect(h.proxy.send('again')).rejects.toThrow(/error/i);
    expect(h.taskSnaps.at(-1)).toEqual({ state: 'error', pending: 0 });
  });

  it('usage merges rate_limit events and context percentage after each result', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('go');
    h.feed(
      sdk({
        type: 'rate_limit_event',
        rate_limit_info: {
          status: 'allowed',
          rateLimitType: 'five_hour',
          utilization: 0.3,
          resetsAt: 5,
        },
      }),
    );
    h.feed(
      sdk({
        type: 'rate_limit_event',
        rate_limit_info: {
          status: 'allowed',
          rateLimitType: 'seven_day',
          utilization: 0.5,
        },
      }),
    );
    h.feed(
      sdk({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'ok',
      }),
    );
    await flush();
    await flush();
    const u = h.proxy.attach().usage;
    expect(u.fiveHourPct).toBe(30);
    expect(u.weekPct).toBe(50);
    expect(u.contextPct).toBe(42);
  });

  it('a getContextUsage failure is ignored', async () => {
    const h = harness({
      ctx: async () => {
        throw new Error('nope');
      },
    });
    await h.proxy.start();
    await h.proxy.send('go');
    h.feed(
      sdk({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'ok',
      }),
    );
    await flush();
    await flush();
    expect(h.proxy.attach().state).toBe('idle');
  });

  it('undoTurn restores, but refuses while running or needs_you', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.undoTurn(1);
    expect(h.deps.restore).toHaveBeenCalledWith(1);
    await h.proxy.send('go');
    await expect(h.proxy.undoTurn(1)).rejects.toThrow();
  });

  it('attach returns a copy', async () => {
    const h = harness();
    await h.proxy.start();
    void h.canUse()('Bash', {}, { signal: sig(), toolUseID: 't1' });
    const a = h.proxy.attach();
    a.pending.length = 0;
    a.items.push({ kind: 'user', id: 'x', turn: 9, text: 'x' });
    a.usage.contextPct = 99;
    expect(h.proxy.attach().pending).toHaveLength(1);
    expect(h.proxy.attach().items).toHaveLength(0);
    expect(h.proxy.attach().usage.contextPct).toBeUndefined();
  });

  it('a clean end of the stream parks the proxy in error and rejects later sends', async () => {
    const h = harness();
    await h.proxy.start();
    h.endNow();
    await flush();
    const snap = h.proxy.attach();
    expect(snap.state).toBe('error');
    expect(snap.error).toBe('Session ended');
    await expect(h.proxy.send('x')).rejects.toThrow(/ended/);
  });

  it('denies every pending approval when the stream ends', async () => {
    const h = harness();
    await h.proxy.start();
    const p = h.canUse()('Bash', {}, { signal: sig(), toolUseID: 't1' });
    h.endNow();
    expect(await p).toMatchObject({
      behavior: 'deny',
      message: 'Session ended',
    });
    const snap = h.proxy.attach();
    expect(snap.pending).toHaveLength(0);
    expect(snap.state).toBe('error');
    expect(h.events.filter((e) => e.type === 'pending').at(-1)).toEqual({
      type: 'pending',
      pending: [],
    });
  });

  it('a send while a turn runs is queued, then sent with its own snapshot after the turn ends', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('a');
    expect(await h.proxy.send('b')).toEqual({ queued: true });
    await flush();
    expect(h.order).toEqual(['snapshot:1', 'push']);
    expect(h.proxy.attach().queued).toEqual(['b']);
    expect(h.proxy.attach().turn).toBe(1);
    expect(h.proxy.attach().state).toBe('running');
    h.feed(result());
    await flush();
    expect(h.order).toEqual([
      'snapshot:1',
      'push',
      'end:1',
      'snapshot:2',
      'push',
    ]);
    expect(h.proxy.attach().queued).toEqual([]);
    // Still running: the queued message is its own turn now.
    expect(h.proxy.attach().state).toBe('running');
    expect(h.proxy.attach().turn).toBe(2);
    await expect(h.proxy.undoTurn(1)).rejects.toThrow(/in progress/);
    h.feed(result());
    await flush();
    expect(h.proxy.attach().state).toBe('idle');
  });

  it('overlapping sends never snapshot mid-turn', async () => {
    const h = harness({
      snapshot: () => new Promise((r) => setTimeout(r, 10)),
    });
    await h.proxy.start();
    await Promise.all([h.proxy.send('a'), h.proxy.send('b')]);
    await flush();
    expect(h.order).toEqual(['snapshot:1', 'push']);
    expect(h.proxy.attach().queued).toEqual(['b']);
  });

  it('a failed send does not poison later sends', async () => {
    let n = 0;
    const h = harness({
      snapshot: async () => {
        if (n++ === 0) throw new Error('git broke');
      },
    });
    await h.proxy.start();
    const first = h.proxy.send('a');
    const second = h.proxy.send('b');
    await expect(first).rejects.toThrow('git broke');
    await second;
    await flush();
    expect(h.prompts).toHaveLength(1);
    expect(h.proxy.attach().turn).toBe(1);
  });

  it('restores waiting Claude messages on resume and clears them when returned to the composer', async () => {
    const store = { read: () => ['first', 'second'], write: vi.fn() };
    const h = harness({ resume: true });
    h.deps.queueStore = store;
    await h.proxy.start();
    expect(h.proxy.attach().queued).toEqual(['first', 'second']);
    expect(h.prompts).toHaveLength(0);
    expect(await h.proxy.interrupt()).toEqual(['first', 'second']);
    expect(store.write).toHaveBeenCalledWith('sid', []);
  });

  it('interrupt and send waits for the current result and snapshots the next prompt once', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('working');
    await h.proxy.send('first');
    const stale = h.proxy.attach().steerToken!;
    await h.proxy.send('second');
    const token = h.proxy.attach().steerToken!;
    await expect(h.proxy.steerQueued(0, stale)).rejects.toThrow(/changed/);
    await expect(h.proxy.steerQueued(1, token)).rejects.toThrow(/changed/);
    expect(h.query.interrupt).not.toHaveBeenCalled();
    await h.proxy.steerQueued(0, token);
    await expect(h.proxy.steerQueued(0, token)).rejects.toThrow(/changed/);
    expect(h.query.interrupt).toHaveBeenCalledTimes(1);
    expect(h.proxy.attach().queued).toEqual(['first', 'second']);
    expect(h.prompts).toHaveLength(1);
    h.feed(result({ subtype: 'error_during_execution' }));
    await flush();
    expect(h.order).toEqual([
      'snapshot:1',
      'push',
      'end:1',
      'snapshot:2',
      'push',
    ]);
    expect(h.proxy.attach().queued).toEqual(['second']);
    expect(h.proxy.attach().steerToken).toBeTruthy();
    await expect(h.proxy.steerQueued(0, token)).rejects.toThrow(/changed/);
    h.feed(result());
    await flush();
    expect(h.prompts).toHaveLength(3);
    expect(h.proxy.attach().queued).toEqual([]);
  });
  it('keeps the queue and allows retry when Claude refuses the interrupt', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('running');
    await h.proxy.send('later');
    vi.mocked(h.query.interrupt).mockRejectedValueOnce(new Error('busy'));
    await expect(
      h.proxy.steerQueued(0, h.proxy.attach().steerToken!),
    ).rejects.toThrow('busy');
    expect(h.proxy.attach().queued).toEqual(['later']);
    await h.proxy.steerQueued(0, h.proxy.attach().steerToken!);
    expect(h.query.interrupt).toHaveBeenCalledTimes(2);
  });
  it('can explicitly send a recovered idle queue without an extra prompt', async () => {
    const h = harness({ resume: true });
    h.deps.queueStore = { read: () => ['recovered'], write: vi.fn() };
    await h.proxy.start();
    await h.proxy.steerQueued(0, h.proxy.attach().steerToken!);
    await flush();
    expect(h.query.interrupt).not.toHaveBeenCalled();
    expect(h.prompts).toHaveLength(1);
    expect(h.proxy.attach().queued).toEqual([]);
  });
  it('interrupt hands queued messages back instead of sending them', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('a');
    await h.proxy.send('b');
    expect(await h.proxy.interrupt()).toEqual(['b']);
    h.feed(result({ subtype: 'error_during_execution' }));
    await flush();
    expect(h.prompts).toHaveLength(1);
    expect(h.proxy.attach().state).toBe('idle');
  });

  it('while a message is being snapshotted, viewers see it running with the text still queued', async () => {
    let release: (() => void) | undefined;
    const h = harness({
      snapshot: (t) =>
        t === 2 ? new Promise<void>((r) => (release = r)) : Promise.resolve(),
    });
    await h.proxy.start();
    await h.proxy.send('a');
    await h.proxy.send('b');
    h.feed(result());
    await flush();
    // Turn 1 is over; b is in its snapshot, not yet sent.
    expect(h.order).toEqual(['snapshot:1', 'push', 'end:1']);
    expect(h.proxy.attach().state).toBe('running');
    expect(h.proxy.attach().queued).toEqual(['b']);
    expect(h.taskSnaps.at(-1)?.state).toBe('running');
    const lastQueued = h.events.filter((e) => e.type === 'queued').at(-1);
    expect(lastQueued).toEqual({ type: 'queued', queued: ['b'] });
    // Stop now: nothing to interrupt yet, so b is stopped as soon as it starts.
    expect(await h.proxy.interrupt()).toEqual([]);
    expect(h.query.interrupt).not.toHaveBeenCalled();
    release?.();
    await flush();
    expect(h.prompts).toHaveLength(2);
    expect(h.query.interrupt).toHaveBeenCalledTimes(1);
    expect(h.proxy.attach().queued).toEqual([]);
    h.feed(result({ subtype: 'error_during_execution' }));
    await flush();
    expect(h.proxy.attach().state).toBe('idle');
  });

  it('a first send counts as running during its snapshot', async () => {
    let release: (() => void) | undefined;
    const h = harness({
      snapshot: () => new Promise<void>((r) => (release = r)),
    });
    await h.proxy.start();
    const sent = h.proxy.send('a');
    await flush();
    expect(h.proxy.attach().state).toBe('running');
    release?.();
    await sent;
    expect(h.proxy.attach().state).toBe('running');
  });

  it('records the turn end and puts the turn diff paths on the turn-end row', async () => {
    const h = harness({
      snapshotEnd: async () => ['/w/made-by-bash.txt', '/w/a.ts'],
    });
    await h.proxy.start();
    await h.proxy.send('go');
    h.feed(result());
    await flush();
    const end = h.proxy.attach().items.find((i) => i.kind === 'turnEnd');
    expect(end).toMatchObject({
      kind: 'turnEnd',
      turn: 1,
      paths: ['/w/made-by-bash.txt', '/w/a.ts'],
    });
    expect(h.deps.snapshotEnd).toHaveBeenCalledWith(1);
  });

  it('a turn sent without a snapshot is marked not undoable', async () => {
    const h = harness({ snapshot: async () => false });
    await h.proxy.start();
    await h.proxy.send('go');
    h.feed(result());
    await flush();
    expect(
      h.proxy.attach().items.find((i) => i.kind === 'turnEnd'),
    ).toMatchObject({ undoable: false });
    expect(h.deps.snapshotEnd).not.toHaveBeenCalled();
  });

  it('numbers new turns above existing snapshots, and surfaces a failed history load', async () => {
    const h = harness({
      resume: true,
      maxSnap: 7,
      history: async () => {
        throw new Error('bad transcript');
      },
    });
    await h.proxy.start();
    expect(h.proxy.attach().warning).toMatch(/bad transcript/);
    await h.proxy.send('x');
    expect(h.order[0]).toBe('snapshot:8');
  });

  it('AskUserQuestion answers go back in updatedInput.answers', async () => {
    const h = harness();
    await h.proxy.start();
    const input = {
      questions: [
        {
          question: 'Which?',
          header: 'Pick',
          options: [
            { label: 'A', description: '' },
            { label: 'B', description: '' },
          ],
          multiSelect: false,
        },
      ],
    };
    const p = h.canUse()('AskUserQuestion', input, {
      signal: sig(),
      toolUseID: 'q1',
    });
    h.proxy.answer('q1', { behavior: 'allow', answers: { 'Which?': 'B' } });
    expect(await p).toEqual({
      behavior: 'allow',
      updatedInput: { ...input, answers: { 'Which?': 'B' } },
    });
  });

  it('tracks the permission mode from init and status messages, and leaves plan when the plan is approved', async () => {
    const h = harness();
    await h.proxy.start();
    expect(h.proxy.permissionMode()).toBeUndefined();
    h.feed(
      sdk({
        type: 'system',
        subtype: 'init',
        model: 'm',
        slash_commands: [],
        cwd: '/w',
        permissionMode: 'plan',
      }),
    );
    await flush();
    expect(h.proxy.permissionMode()).toBe('plan');
    h.feed(
      sdk({
        type: 'system',
        subtype: 'status',
        status: null,
        permissionMode: 'acceptEdits',
      }),
    );
    await flush();
    expect(h.proxy.permissionMode()).toBe('acceptEdits');
    // A status message without a mode keeps the last one.
    h.feed(sdk({ type: 'system', subtype: 'status', status: 'compacting' }));
    await flush();
    expect(h.proxy.permissionMode()).toBe('acceptEdits');
    h.feed(
      sdk({
        type: 'system',
        subtype: 'status',
        status: null,
        permissionMode: 'plan',
      }),
    );
    await flush();
    // Denying the plan stays in plan mode; approving it leaves plan mode at once.
    const denied = h.canUse()(
      'ExitPlanMode',
      { plan: 'p' },
      { signal: sig(), toolUseID: 'x1' },
    );
    h.proxy.answer('x1', { behavior: 'deny', message: 'no' });
    await denied;
    expect(h.proxy.permissionMode()).toBe('plan');
    const approved = h.canUse()(
      'ExitPlanMode',
      { plan: 'p' },
      { signal: sig(), toolUseID: 'x2' },
    );
    h.proxy.answer('x2', { behavior: 'allow' });
    await approved;
    expect(h.proxy.permissionMode()).not.toBe('plan');
  });

  it('exits after the session ends, and after 15 idle minutes with no viewer', async () => {
    const h = harness();
    await h.proxy.start();
    expect(h.proxy.shouldExit(1000)).toBe(false);
    h.advance(14 * 60_000);
    h.proxy.ping();
    h.advance(14 * 60_000);
    expect(h.proxy.shouldExit(1000 + 28 * 60_000)).toBe(false);
    expect(h.proxy.shouldExit(1000 + 29 * 60_000 + 1)).toBe(true);
    await h.proxy.send('go');
    expect(h.proxy.shouldExit(Number.MAX_SAFE_INTEGER)).toBe(false);
    const e = harness();
    await e.proxy.start();
    e.endNow();
    await flush();
    expect(e.proxy.shouldExit(1000)).toBe(false);
    expect(e.proxy.shouldExit(1000 + 3000)).toBe(true);
  });

  it('a status read is not activity: a polled idle session still stops', async () => {
    const h = harness();
    await h.proxy.start();
    for (let i = 0; i < 15; i++) {
      h.advance(60_000);
      expect(h.proxy.status()).toEqual({
        state: 'idle',
        pending: 0,
        agents: 0,
      });
    }
    expect(h.proxy.shouldExit(1000 + 15 * 60_000 + 1)).toBe(true);
  });

  it('a resumed session keeps running: there is no other-writer check or elsewhere stop', async () => {
    const h = harness({ resume: true });
    await h.proxy.start();
    expect('checkElsewhere' in h.proxy).toBe(false);
    expect(Object.keys(h.deps)).not.toContain('otherWriters');
    h.advance(10 * 60_000);
    h.proxy.ping();
    const snap = h.proxy.attach();
    expect(snap.state).toBe('idle');
    expect(snap).not.toHaveProperty('elsewhere');
    expect(snap.error).toBeUndefined();
    expect(
      h.events.some((e) => e.type === 'state' && e.state === 'error'),
    ).toBe(false);
    expect(h.proxy.shouldExit(1000 + 10 * 60_000)).toBe(false);
  });

  it('a hung getContextUsage does not stall the stream', async () => {
    const h = harness({ ctx: () => new Promise(() => undefined) });
    await h.proxy.start();
    await h.proxy.send('go');
    h.feed(
      sdk({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'ok',
      }),
    );
    h.feed(
      sdk({
        type: 'rate_limit_event',
        rate_limit_info: {
          status: 'allowed',
          rateLimitType: 'five_hour',
          utilization: 0.3,
        },
      }),
    );
    await flush();
    expect(h.proxy.attach().usage.fiveHourPct).toBe(30);
  });
});

describe('history turn rows', () => {
  const rec = (type: 'user' | 'assistant', uuid: string, content: unknown) =>
    ({
      type,
      uuid,
      session_id: 's',
      parent_tool_use_id: null,
      parent_agent_id: null,
      message: { role: type, content },
    }) as unknown as SessionMessage;
  const history = [
    rec('user', 'h1', 'question'),
    rec('assistant', 'h2', [{ type: 'text', text: 'All done. Extra.' }]),
  ];

  it('resume adds turn rows from historyTurnEnds and they appear in attach()', async () => {
    const h = harness({
      resume: true,
      history,
      historyTurnEnds: async () => [{ turn: 1, paths: ['/w/a.txt'] }],
    });
    await h.proxy.start();
    expect(h.proxy.attach().items.map((i) => i.kind)).toEqual([
      'user',
      'assistant',
      'turnEnd',
    ]);
    expect(h.proxy.attach().items[2]).toMatchObject({
      id: 'turnEnd-1',
      paths: ['/w/a.txt'],
    });
  });

  it('a failing historyTurnEnds keeps history and warns', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const h = harness({
      resume: true,
      history,
      historyTurnEnds: async () => {
        throw new Error('git broke');
      },
    });
    await h.proxy.start();
    expect(h.proxy.attach().items.map((i) => i.kind)).toEqual([
      'user',
      'assistant',
    ]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('SessionProxy lastTurnEndedAt', () => {
  it('is unset until a turn ends, then holds the time the turn ended', async () => {
    const h = harness();
    await h.proxy.start();
    expect(h.proxy.lastTurnEndedAt()).toBeUndefined();
    await h.proxy.send('hello');
    await flush();
    h.advance(5000);
    h.feed(result());
    await flush();
    expect(h.proxy.attach().state).toBe('idle');
    expect(h.proxy.lastTurnEndedAt()).toBe(6000);
  });
});

describe('SessionProxy sub-agents', () => {
  const agentUse = (id: string) =>
    sdk({
      type: 'assistant',
      parent_tool_use_id: null,
      message: {
        content: [
          {
            type: 'tool_use',
            id,
            name: 'Agent',
            input: { description: 'Fix it', prompt: 'p' },
          },
        ],
      },
    });

  it('status counts running sub-agents, so lists can show the session as working', async () => {
    const h = harness();
    await h.proxy.start();
    expect(h.proxy.status().agents).toBe(0);
    h.feed(agentUse('T1'));
    await flush();
    expect(h.proxy.status().agents).toBe(1);
  });

  it('sub-agent messages are kept per tool use and emitted as subItems', async () => {
    const h = harness();
    await h.proxy.start();
    h.feed(agentUse('T1'));
    h.feed(
      sdk({
        type: 'assistant',
        parent_tool_use_id: 'T1',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'b1',
              name: 'Bash',
              input: { command: 'ls' },
            },
          ],
        },
      }),
    );
    await flush();
    expect(h.proxy.attach().items.map((i) => i.kind)).toEqual(['subagent']);
    expect(h.proxy.attach().items[0]).toMatchObject({
      toolUses: 1,
      startedAt: 1000,
    });
    expect(h.proxy.subagent('T1').items.map((i) => i.id)).toEqual(['b1']);
    expect(
      h.events.some((e) => e.type === 'subItems' && e.toolUseId === 'T1'),
    ).toBe(true);
  });

  it('attach() lists cards started by sub-agents as nestedAgents', async () => {
    const h = harness();
    await h.proxy.start();
    h.feed(agentUse('T1'));
    h.feed(
      sdk({
        type: 'assistant',
        parent_tool_use_id: 'T1',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'T2',
              name: 'Agent',
              input: { description: 'Inner', prompt: 'q' },
            },
          ],
        },
      }),
    );
    await flush();
    expect(h.proxy.attach().nestedAgents?.map((a) => [a.id, a.status])).toEqual(
      [['T2', 'running']],
    );
  });

  it('subagent() returns [] for an unknown id', async () => {
    const h = harness();
    await h.proxy.start();
    expect(h.proxy.subagent('nope').items).toEqual([]);
  });

  it('stopSubagent calls stopTask with the task id, falling back to the agent id', async () => {
    const h = harness();
    const stopTask = vi.fn(async () => undefined);
    (h.query as QueryLike & { stopTask: typeof stopTask }).stopTask = stopTask;
    await h.proxy.start();
    h.feed(agentUse('T1'));
    h.feed(
      sdk({
        type: 'system',
        subtype: 'task_started',
        task_id: 'k1',
        tool_use_id: 'T1',
        description: 'Fix it',
      }),
    );
    h.feed(agentUse('T2'));
    h.feed(
      sdk({
        type: 'user',
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'T2',
              content: 'Async agent launched successfully.\nagentId: a2',
            },
          ],
        },
      }),
    );
    await flush();
    expect(await h.proxy.stopSubagent('T1')).toEqual({ ok: true });
    expect(stopTask).toHaveBeenCalledWith('k1');
    expect(await h.proxy.stopSubagent('T2')).toEqual({ ok: true });
    expect(stopTask).toHaveBeenCalledWith('a2');
  });

  it('stopSubagent on a finished or unknown card returns ok false', async () => {
    const h = harness();
    const stopTask = vi.fn(async () => undefined);
    (h.query as QueryLike & { stopTask: typeof stopTask }).stopTask = stopTask;
    await h.proxy.start();
    h.feed(agentUse('T1'));
    h.feed(
      sdk({
        type: 'user',
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'T1',
              content: 'Report.\nagentId: a1',
            },
          ],
        },
      }),
    );
    await flush();
    expect(await h.proxy.stopSubagent('T1')).toEqual({ ok: false });
    expect(await h.proxy.stopSubagent('zzz')).toEqual({ ok: false });
    expect(stopTask).not.toHaveBeenCalled();
  });
});

describe('presence (push notifications)', () => {
  it('needsYouSince starts with the first question and clears when none is left', async () => {
    const h = harness();
    await h.proxy.start();
    expect(h.proxy.presence(1000).needsYouSince).toBeUndefined();
    void h.canUse()(
      'Bash',
      { command: 'ls' },
      { signal: sig(), toolUseID: 'q1' },
    );
    h.advance(2000);
    void h.canUse()(
      'Bash',
      { command: 'pwd' },
      { signal: sig(), toolUseID: 'q2' },
    );
    expect(h.proxy.presence(3000).needsYouSince).toBe(1000);
    h.proxy.answer('q1', { behavior: 'allow' });
    expect(h.proxy.presence(3000).needsYouSince).toBe(1000);
    h.proxy.answer('q2', { behavior: 'deny', message: 'no' });
    expect(h.proxy.presence(3000).needsYouSince).toBeUndefined();
  });

  it('a visible report counts as looking for 40 s, a hidden one ends it at once', async () => {
    const h = harness();
    await h.proxy.start();
    h.proxy.ping({ viewerId: 'desk', visible: true });
    expect(h.proxy.presence(1000 + 39_000)).toMatchObject({
      lookingNow: true,
      lastLookedAt: 1000 + 39_000,
    });
    expect(h.proxy.presence(1000 + 41_000)).toMatchObject({
      lookingNow: false,
      lastLookedAt: 1000,
    });
    h.advance(5000);
    h.proxy.ping({ viewerId: 'desk', visible: false });
    expect(h.proxy.presence(6000)).toMatchObject({
      lookingNow: false,
      lastLookedAt: 1000,
    });
  });

  it('a remote viewer is counted and can be the one looking', async () => {
    const h = harness();
    await h.proxy.start();
    h.proxy.ping({ viewerId: 'desk', visible: false });
    h.proxy.ping({ viewerId: 'phone', visible: true, remote: true });
    expect(h.proxy.presence(1000)).toMatchObject({
      lookingNow: true,
      remoteViewers: 1,
    });
  });

  it('a plain ping still keeps the proxy alive and says nothing about looking', async () => {
    const h = harness();
    await h.proxy.start();
    h.proxy.ping();
    expect(h.proxy.presence(1000)).toEqual({
      lookingNow: false,
      remoteViewers: 0,
    });
  });
});

describe('SessionProxy sub-agents: review fixes', () => {
  const agentUse = (id: string, bg = false) =>
    sdk({
      type: 'assistant',
      parent_tool_use_id: null,
      message: {
        content: [
          {
            type: 'tool_use',
            id,
            name: 'Agent',
            input: {
              description: 'Fix it',
              prompt: 'p',
              run_in_background: bg,
            },
          },
        ],
      },
    });

  it('when the stream ends, running cards become stopped and are emitted', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('go');
    h.feed(agentUse('T1'));
    await flush();
    h.endNow();
    await flush();
    const card = h.proxy.attach().items.find((i) => i.id === 'T1');
    expect(card).toMatchObject({ kind: 'subagent', status: 'stopped' });
    expect(
      h.events.some(
        (e) =>
          e.type === 'items' &&
          e.items.some(
            (i) =>
              i.id === 'T1' && i.kind === 'subagent' && i.status === 'stopped',
          ),
      ),
    ).toBe(true);
  });

  it('does not exit while a sub-agent runs (up to 2 hours), and sub-agent messages count as activity', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('go');
    h.feed(agentUse('T1', true));
    h.feed(
      sdk({
        type: 'user',
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'T1',
              content: 'Async agent launched successfully.\nagentId: a1',
            },
          ],
        },
      }),
    );
    h.feed(result());
    await flush();
    expect(h.proxy.attach().state).toBe('idle');
    // Idle, but a background agent still runs: no exit at 15 minutes...
    expect(h.proxy.shouldExit(1000 + IDLE_STOP_MS + 1)).toBe(false);
    // ...until the 2-hour ceiling with nothing heard.
    expect(h.proxy.shouldExit(1000 + SUBAGENT_IDLE_CEILING_MS + 1)).toBe(true);
    // A sub-agent message is activity.
    h.advance(SUBAGENT_IDLE_CEILING_MS);
    h.feed(
      sdk({
        type: 'assistant',
        parent_tool_use_id: 'T1',
        message: { content: [{ type: 'text', text: 'still going' }] },
      }),
    );
    await flush();
    expect(h.proxy.shouldExit(1000 + SUBAGENT_IDLE_CEILING_MS + 60_000)).toBe(
      false,
    );
  });

  it('a turn the CLI starts by itself (background completion while idle) is turn n+1 with its own snapshot', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('go');
    h.feed(result());
    await flush();
    expect(h.proxy.attach().turn).toBe(1);
    expect(h.proxy.attach().state).toBe('idle');
    // The notice arrives as a user record, then Claude answers on its own.
    h.feed(
      sdk({
        type: 'user',
        origin: { kind: 'task-notification' },
        parent_tool_use_id: null,
        message: {
          role: 'user',
          content:
            '<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n<summary>x</summary>\n</task-notification>',
        },
      }),
    );
    h.feed(
      sdk({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: 'The agent finished.' }] },
      }),
    );
    await flush();
    expect(h.proxy.attach().state).toBe('running');
    expect(h.proxy.attach().turn).toBe(2);
    expect(h.order).toContain('snapshot:2');
    const said = h.proxy
      .attach()
      .items.find(
        (i) => i.kind === 'assistant' && i.text === 'The agent finished.',
      );
    expect(said?.turn).toBe(2);
    h.feed(result());
    await flush();
    expect(h.proxy.attach().state).toBe('idle');
    expect(h.proxy.attach().items.some((i) => i.id === 'turnEnd-2')).toBe(true);
    expect(h.order.indexOf('snapshot:2')).toBeLessThan(
      h.order.indexOf('end:2'),
    );
    // A sub-agent's own message while idle does not start a turn.
    h.feed(
      sdk({
        type: 'assistant',
        parent_tool_use_id: 'T9',
        message: { content: [{ type: 'text', text: 'sub' }] },
      }),
    );
    await flush();
    expect(h.proxy.attach().state).toBe('idle');
  });

  const notice = () =>
    sdk({
      type: 'user',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content:
          '<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n<summary>x</summary>\n</task-notification>',
      },
    });
  const said = (text: string) =>
    sdk({
      type: 'assistant',
      parent_tool_use_id: null,
      message: { content: [{ type: 'text', text }] },
    });
  const count = (order: string[], k: string) =>
    order.filter((o) => o === k).length;

  it("a background sub-agent's permission request while idle asks but does not start a turn", async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('go');
    h.feed(result());
    await flush();
    const p = h.canUse()(
      'Bash',
      { command: 'ls' },
      { signal: sig(), toolUseID: 'sb1', agentID: 'a1' },
    );
    await flush();
    expect(h.proxy.attach().state).toBe('needs_you');
    expect(h.proxy.attach().turn).toBe(1);
    expect(h.proxy.answer('sb1', { behavior: 'allow' })).toEqual({ ok: true });
    await expect(p).resolves.toMatchObject({ behavior: 'allow' });
    await flush();
    expect(h.proxy.attach().state).toBe('idle');
    // The CLI's own turn after it is still n+1, snapshotted, and ends once.
    h.feed(notice());
    h.feed(said('Done.'));
    await flush();
    expect(h.proxy.attach().turn).toBe(2);
    expect(h.order).toContain('snapshot:2');
    h.feed(result());
    await flush();
    expect(h.proxy.attach().state).toBe('idle');
    expect(count(h.order, 'end:1')).toBe(1);
    expect(count(h.order, 'end:2')).toBe(1);
  });

  it('a turn the CLI starts while the last turn is still ending becomes n+1 after it', async () => {
    let release: (() => void) | undefined;
    const h = harness({
      snapshotEnd: (t) =>
        t === 1
          ? new Promise<null>((r) => (release = () => r(null)))
          : Promise.resolve(null),
    });
    await h.proxy.start();
    await h.proxy.send('go');
    h.feed(result());
    await flush();
    expect(release).toBeDefined(); // finishTurn(1) is waiting on snapshotEnd
    h.feed(notice());
    h.feed(said('Back again.'));
    await flush();
    expect(h.proxy.attach().turn).toBe(2);
    const it2 = h.proxy
      .attach()
      .items.find((i) => i.kind === 'assistant' && i.text === 'Back again.');
    expect(it2?.turn).toBe(2);
    expect(h.order).not.toContain('snapshot:2'); // waits for turn 1 to finish recording
    release?.();
    await flush();
    expect(h.order.indexOf('end:1')).toBeLessThan(
      h.order.indexOf('snapshot:2'),
    );
    expect(h.proxy.attach().state).toBe('running'); // turn 1 ending does not end turn 2
    h.feed(result());
    await flush();
    expect(h.proxy.attach().state).toBe('idle');
    expect(count(h.order, 'end:2')).toBe(1);
  });

  it("a main-thread tool in a turn the CLI started waits for that turn's snapshot", async () => {
    let release: (() => void) | undefined;
    const h = harness({
      snapshot: (t) =>
        t === 2 ? new Promise<void>((r) => (release = r)) : Promise.resolve(),
    });
    await h.proxy.start();
    await h.proxy.send('go');
    h.feed(result());
    await flush();
    h.feed(notice());
    h.feed(
      sdk({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [{ type: 'tool_use', id: 'e1', name: 'Edit', input: {} }],
        },
      }),
    );
    await flush();
    let done = false;
    const p = h
      .canUse()('Edit', {}, { signal: sig(), toolUseID: 'e1' })
      .then((r) => {
        done = true;
        return r;
      });
    await flush();
    h.proxy.answer('e1', { behavior: 'allow' });
    await flush();
    expect(done).toBe(false);
    release?.();
    await expect(p).resolves.toMatchObject({ behavior: 'allow' });
  });

  it('keeps only running sub-agents and the most recently finished ones in memory', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('go');
    for (let i = 0; i < 12; i++) {
      h.feed(agentUse(`T${i}`));
      h.feed(
        sdk({
          type: 'assistant',
          parent_tool_use_id: `T${i}`,
          message: { content: [{ type: 'text', text: 'hi' }] },
        }),
      );
    }
    for (let i = 0; i < 12; i++) {
      h.advance(10);
      h.feed(
        sdk({
          type: 'user',
          parent_tool_use_id: null,
          message: {
            content: [
              { type: 'tool_result', tool_use_id: `T${i}`, content: 'Report.' },
            ],
          },
        }),
      );
    }
    await flush();
    expect(h.proxy.subagent('T0').items).toEqual([]);
    expect(h.proxy.subagent('T11').items.length).toBe(1);
  });
});

describe('SessionProxy choices', () => {
  const budget: PendingChoice = {
    title: 'Spending limit for generated assets',
    body: 'Pick a limit for this session.',
    options: [
      { id: 'cap5', label: '$5' },
      { id: 'cap10', label: '$10' },
    ],
  };

  it('a choice is pending, counts as needs_you and is in attach()', async () => {
    const h = harness();
    await h.proxy.start();
    void h.proxy.askChoice(budget, sig());
    const snap = h.proxy.attach();
    expect(snap.state).toBe('needs_you');
    expect(snap.pending).toHaveLength(1);
    expect(snap.pending[0]).toMatchObject({
      toolName: ASSET_BUDGET_TOOL,
      input: {},
      canAlwaysAllow: false,
      choice: budget,
    });
    expect(h.taskSnaps.at(-1)).toEqual({ state: 'needs_you', pending: 1 });
    expect(h.proxy.presence(5000).needsYouSince).toBe(1000);
    const last = h.events.filter((e) => e.type === 'pending').at(-1);
    expect(last).toMatchObject({ pending: [{ choice: budget }] });
  });

  it('answering with answers.choice resolves chosen and clears it', async () => {
    const h = harness();
    await h.proxy.start();
    const p = h.proxy.askChoice(budget, sig());
    const id = h.proxy.attach().pending[0]?.id ?? '';
    expect(
      h.proxy.answer(id, { behavior: 'allow', answers: { choice: 'cap10' } }),
    ).toEqual({ ok: true });
    expect(await p).toEqual({ kind: 'chosen', optionId: 'cap10' });
    expect(h.proxy.attach().pending).toHaveLength(0);
    expect(h.proxy.attach().state).toBe('idle');
    expect(h.proxy.answer(id, { behavior: 'deny', message: 'x' })).toEqual({
      ok: false,
    });
  });

  it('an unknown option id returns ok false and keeps the card', async () => {
    const h = harness();
    await h.proxy.start();
    const p = h.proxy.askChoice(budget, sig());
    const id = h.proxy.attach().pending[0]?.id ?? '';
    expect(
      h.proxy.answer(id, { behavior: 'allow', answers: { choice: 'cap99' } }),
    ).toEqual({ ok: false });
    expect(h.proxy.answer(id, { behavior: 'allow' })).toEqual({ ok: false });
    expect(h.proxy.attach().pending).toHaveLength(1);
    expect(h.proxy.attach().state).toBe('needs_you');
    h.proxy.answer(id, { behavior: 'allow', answers: { choice: 'cap5' } });
    expect(await p).toEqual({ kind: 'chosen', optionId: 'cap5' });
  });

  it('deny resolves declined', async () => {
    const h = harness();
    await h.proxy.start();
    const p = h.proxy.askChoice(budget, sig());
    const id = h.proxy.attach().pending[0]?.id ?? '';
    expect(h.proxy.answer(id, { behavior: 'deny', message: 'no' })).toEqual({
      ok: true,
    });
    expect(await p).toEqual({ kind: 'declined' });
    expect(h.proxy.attach().pending).toHaveLength(0);
  });

  it('aborting the signal removes the card', async () => {
    const h = harness();
    await h.proxy.start();
    const ac = new AbortController();
    const p = h.proxy.askChoice(budget, ac.signal);
    const id = h.proxy.attach().pending[0]?.id ?? '';
    ac.abort();
    expect(await p).toEqual({ kind: 'cancelled' });
    expect(h.proxy.attach().pending).toHaveLength(0);
    expect(h.proxy.attach().state).toBe('idle');
    expect(h.proxy.answer(id, { behavior: 'deny', message: 'x' })).toEqual({
      ok: false,
    });
    // An already aborted signal never shows a card.
    const done = new AbortController();
    done.abort();
    expect(await h.proxy.askChoice(budget, done.signal)).toEqual({
      kind: 'cancelled',
    });
    expect(h.proxy.attach().pending).toHaveLength(0);
  });

  it('interrupt cancels every approval without waiting for SDK abort and frees send', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('make a logo');
    // Both requests must settle even if the SDK never aborts the tool.
    const ac = new AbortController();
    const tool = h.canUse()('Bash', {}, { signal: ac.signal, toolUseID: 't1' });
    const p = h.proxy.askChoice(budget, sig());
    expect(h.proxy.attach().pending).toHaveLength(2);
    expect(await h.proxy.interrupt()).toEqual([]);
    expect(await p).toEqual({ kind: 'cancelled' });
    expect(await tool).toMatchObject({ behavior: 'deny' });
    expect(h.proxy.answer('t1', { behavior: 'allow' })).toEqual({ ok: false });
    expect(
      await h.canUse()('Bash', {}, { signal: sig(), toolUseID: 'late' }),
    ).toMatchObject({ behavior: 'deny' });
    ac.abort(); // A late SDK abort cannot revive a cancelled card.
    expect(h.proxy.attach().pending).toHaveLength(0);
    expect(h.proxy.attach().state).not.toBe('needs_you');
    h.feed(result({ subtype: 'error_during_execution' }));
    await flush();
    expect(h.proxy.attach().state).toBe('idle');
    expect(await h.proxy.send('next')).toEqual({ queued: false });
    expect(h.prompts).toHaveLength(2);
    const next = h.canUse()('Bash', {}, { signal: sig(), toolUseID: 'next' });
    expect(h.proxy.attach().pending.map((x) => x.id)).toEqual(['next']);
    h.proxy.close();
    expect(await next).toMatchObject({ behavior: 'deny' });
    expect(h.proxy.attach().pending).toEqual([]);
  });

  it('interrupt while idle cancels the choice and the next send is not queued', async () => {
    const h = harness();
    await h.proxy.start();
    const p = h.proxy.askChoice(budget, sig());
    await h.proxy.interrupt();
    expect(await p).toEqual({ kind: 'cancelled' });
    expect(h.proxy.attach().state).toBe('idle');
    expect(h.taskSnaps.at(-1)).toEqual({ state: 'idle', pending: 0 });
    expect(await h.proxy.send('next')).toEqual({ queued: false });
  });

  it('a message queued behind a choice is sent when the card is aborted while idle', async () => {
    const h = harness();
    await h.proxy.start();
    const ac = new AbortController();
    const p = h.proxy.askChoice(budget, ac.signal);
    expect(await h.proxy.send('x')).toEqual({ queued: true });
    expect(h.prompts).toHaveLength(0);
    ac.abort();
    expect(await p).toEqual({ kind: 'cancelled' });
    await flush();
    expect(h.prompts).toHaveLength(1);
    expect(h.proxy.attach().queued).toEqual([]);
    expect(h.proxy.attach().state).toBe('running');
  });

  it('a message queued behind a choice is sent when the card is answered while idle', async () => {
    const h = harness();
    await h.proxy.start();
    const p = h.proxy.askChoice(budget, sig());
    expect(await h.proxy.send('x')).toEqual({ queued: true });
    const id = h.proxy.attach().pending[0]?.id ?? '';
    h.proxy.answer(id, { behavior: 'allow', answers: { choice: 'cap5' } });
    expect(await p).toEqual({ kind: 'chosen', optionId: 'cap5' });
    await flush();
    expect(h.prompts).toHaveLength(1);
    expect(h.proxy.attach().queued).toEqual([]);
  });

  it('a message queued behind an idle approval is sent once it is answered', async () => {
    const h = harness();
    await h.proxy.start();
    // A background sub-agent asks while no turn of ours runs.
    const tool = h.canUse()(
      'Bash',
      {},
      {
        signal: sig(),
        toolUseID: 't1',
        agentID: 'sub1',
      },
    );
    expect(await h.proxy.send('x')).toEqual({ queued: true });
    h.proxy.answer('t1', { behavior: 'allow' });
    await tool;
    await flush();
    expect(h.prompts).toHaveLength(1);
  });

  it('a queued message still waits for the turn when a choice leaves mid-turn', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('a');
    const ac = new AbortController();
    void h.proxy.askChoice(budget, ac.signal);
    expect(await h.proxy.send('b')).toEqual({ queued: true });
    ac.abort();
    await flush();
    expect(h.prompts).toHaveLength(1);
    expect(h.proxy.attach().queued).toEqual(['b']);
    h.feed(result());
    await flush();
    expect(h.prompts).toHaveLength(2);
  });

  it('session end cancels choices', async () => {
    const h = harness();
    await h.proxy.start();
    const p = h.proxy.askChoice(budget, sig());
    const tool = h.canUse()('Bash', {}, { signal: sig(), toolUseID: 't1' });
    h.endNow();
    await flush();
    expect(await p).toEqual({ kind: 'cancelled' });
    expect(await tool).toMatchObject({
      behavior: 'deny',
      message: 'Session ended',
    });
    expect(h.proxy.attach().pending).toHaveLength(0);
    // Asking after the end never shows a card.
    expect(await h.proxy.askChoice(budget, sig())).toEqual({
      kind: 'cancelled',
    });
    expect(h.proxy.attach().pending).toHaveLength(0);
  });

  it('start options use the claude_code preset with ASSET_PROMPT appended', async () => {
    const { ASSET_PROMPT } = await import('../../../shared/harness/assets');
    const { assetQueryOptions } =
      await import('../../../client/harness/assetTools/queryOptions');
    const h = harness();
    h.deps.queryOptions = () =>
      assetQueryOptions({ mcpServers: {}, allowedTools: [] });
    await h.proxy.start();
    expect(h.options().systemPrompt).toEqual({
      type: 'preset',
      preset: 'claude_code',
      append: ASSET_PROMPT,
    });
    expect(ASSET_PROMPT).not.toContain('\u2014');
  });

  it('queryOptions are merged into the start options', async () => {
    const h = harness();
    h.deps.queryOptions = () => ({
      allowedTools: [assetToolName('generate_image')],
      systemPrompt: { type: 'preset', preset: 'claude_code', append: 'x' },
    });
    await h.proxy.start();
    expect(h.options().allowedTools).toEqual([
      'mcp__ugly_assets__generate_image',
    ]);
    expect(h.options().systemPrompt).toEqual({
      type: 'preset',
      preset: 'claude_code',
      append: 'x',
    });
    expect(h.options().cwd).toBe('/w');
    expect(typeof h.options().canUseTool).toBe('function');
  });

  it('queryOptions cannot clobber canUseTool, resume, sessionId, cwd or model', async () => {
    const h = harness();
    const rogue = vi.fn();
    // Extra keys a looser caller might pass; the narrow type alone would reject them.
    const extra = {
      mcpServers: {},
      canUseTool: rogue,
      cwd: '/elsewhere',
      resume: 'other',
      sessionId: 'other',
      model: 'haiku',
      permissionMode: 'bypassPermissions',
      // An env would replace the scrubbed process.env the CLI inherits.
      env: { UGLY_AUTH_TOKEN: 'fake-token' },
    };
    h.deps.queryOptions = () => extra;
    await h.proxy.start();
    const o = h.options();
    expect(o.cwd).toBe('/w');
    expect(o.sessionId).toBe('sid');
    expect(o.resume).toBeUndefined();
    expect(o.model).toBeUndefined();
    expect(o.permissionMode).toBeUndefined();
    expect(o.env).toBeUndefined();
    expect(o.canUseTool).not.toBe(rogue);
    expect(o.mcpServers).toEqual({});
  });

  it('asset tools are allowed without a pending entry, blender_run still asks', async () => {
    const h = harness();
    await h.proxy.start();
    const input = { prompt: 'a red fox' };
    expect(
      await h.canUse()(assetToolName('generate_image'), input, {
        signal: sig(),
        toolUseID: 'a1',
      }),
    ).toEqual({ behavior: 'allow', updatedInput: input });
    expect(h.events.filter((e) => e.type === 'pending')).toHaveLength(0);
    void h.canUse()(
      assetToolName('blender_run'),
      { script: 'x' },
      { signal: sig(), toolUseID: 'b1' },
    );
    expect(h.proxy.attach().pending.map((x) => x.id)).toEqual(['b1']);
    expect(isAutoAllowedAssetTool('mcp__ugly_assets__convert_media')).toBe(
      true,
    );
    expect(isAutoAllowedAssetTool('mcp__other__generate_image')).toBe(false);
    expect(isAutoAllowedAssetTool('Bash')).toBe(false);
  });

  it('blender_run goes through canUseTool: it waits for the user and runs only when allowed', async () => {
    const h = harness();
    h.deps.queryOptions = () => ({
      allowedTools: [assetToolName('generate_image')],
    });
    await h.proxy.start();
    const input = { script: 'import bpy' };
    const p = h.canUse()(assetToolName('blender_run'), input, {
      signal: sig(),
      toolUseID: 'bl1',
    });
    expect(h.proxy.attach().pending[0]).toMatchObject({
      id: 'bl1',
      toolName: assetToolName('blender_run'),
    });
    expect(h.proxy.attach().state).toBe('needs_you');
    expect(h.proxy.answer('bl1', { behavior: 'deny', message: 'no' })).toEqual({
      ok: true,
    });
    expect((await p).behavior).toBe('deny');
  });

  it('turnSnapshotReady: with allowedTools (canUseTool never called) an asset write waits for the Claude-started turn snapshot', async () => {
    let release: (() => void) | undefined;
    const h = harness({
      snapshot: () => new Promise<void>((r) => (release = r)),
    });
    h.deps.queryOptions = () => ({
      allowedTools: [assetToolName('generate_image')],
    });
    await h.proxy.start();
    // Claude starts a turn by itself and calls the tool; the CLI allows it by rule.
    h.feed(
      sdk({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'g1',
              name: assetToolName('generate_image'),
              input: { path: 'a.png', prompt: 'p' },
            },
          ],
        },
      }),
    );
    await flush();
    const order: string[] = [];
    const write = h.proxy.turnSnapshotReady(sig()).then(() => {
      order.push('write');
    });
    await flush();
    expect(order).toEqual([]);
    release?.();
    await write;
    expect(order).toEqual(['write']);
    expect(h.order).toContain('snapshot:1');
  });

  it('turnSnapshotReady: an MCP call that arrives before the Claude-started turn is consumed still waits for its snapshot', async () => {
    let release: (() => void) | undefined;
    const h = harness({
      snapshot: () => new Promise<void>((r) => (release = r)),
    });
    await h.proxy.start();
    // The tool call reaches the server first; the assistant message is consumed after.
    const order: string[] = [];
    const write = h.proxy.turnSnapshotReady(sig()).then(() => {
      order.push('write');
    });
    h.feed(
      sdk({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: 'converting' }] },
      }),
    );
    await flush();
    expect(h.deps.snapshot).toHaveBeenCalledWith(1);
    expect(order).toEqual([]);
    release?.();
    await write;
    expect(order).toEqual(['write']);
    expect(h.order).toContain('snapshot:1');
  });

  it('turnSnapshotReady: an abort during the early-call grace settles it without the grace timer', async () => {
    const h = harness();
    await h.proxy.start();
    // Timers frozen: only the abort path can settle the call, the grace timer cannot.
    vi.useFakeTimers();
    try {
      const ac = new AbortController();
      let done = false;
      const p = h.proxy.turnSnapshotReady(ac.signal).then(() => {
        done = true;
      });
      for (let i = 0; i < 5; i++) await Promise.resolve();
      expect(done).toBe(false);
      ac.abort();
      for (let i = 0; i < 5; i++) await Promise.resolve();
      expect(done).toBe(true);
      await p;
      // An already aborted signal does not wait at all.
      let done2 = false;
      void h.proxy.turnSnapshotReady(ac.signal).then(() => {
        done2 = true;
      });
      for (let i = 0; i < 5; i++) await Promise.resolve();
      expect(done2).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('turnSnapshotReady never starts a turn: an idle sub-agent asset call leaves the session idle and a send dispatches at once', async () => {
    const h = harness();
    await h.proxy.start();
    // A background sub-agent's generate_image while the main thread is idle.
    await h.proxy.turnSnapshotReady(sig());
    expect(h.proxy.attach().state).toBe('idle');
    expect(h.order).not.toContain('snapshot:1');
    const r = await h.proxy.send('next');
    expect(r.queued).toBe(false);
    await flush();
    expect(h.prompts).toHaveLength(1);
    expect(h.order).toEqual(['snapshot:1', 'push']);
  });

  it('turnSnapshotReady returns promptly when its signal aborts (Stop)', async () => {
    const h = harness({ snapshot: () => new Promise<void>(() => undefined) });
    await h.proxy.start();
    h.feed(
      sdk({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { content: [{ type: 'text', text: 'working' }] },
      }),
    );
    await flush();
    const ac = new AbortController();
    let done = false;
    const p = h.proxy.turnSnapshotReady(ac.signal).then(() => {
      done = true;
    });
    await flush();
    expect(done).toBe(false);
    ac.abort();
    await p;
    expect(done).toBe(true);
    // An already aborted signal does not wait at all.
    await h.proxy.turnSnapshotReady(ac.signal);
  });

  it('an asset tool in a Claude-started turn still waits for its snapshot', async () => {
    let release: (() => void) | undefined;
    const h = harness({
      snapshot: () => new Promise<void>((r) => (release = r)),
    });
    await h.proxy.start();
    let settled = false;
    const p = h
      .canUse()(
        assetToolName('generate_image'),
        {},
        {
          signal: sig(),
          toolUseID: 'a1',
        },
      )
      .then((r) => {
        settled = true;
        return r;
      });
    await flush();
    expect(settled).toBe(false);
    release?.();
    expect(await p).toMatchObject({ behavior: 'allow' });
  });

  it('setAssetSpend emits a usage event and attach() carries usage.assets', async () => {
    const h = harness();
    await h.proxy.start();
    const view: AssetSpendView = {
      cap: { kind: 'usd', usd: 5 },
      spentUsd: 0.4,
      entries: [
        {
          id: 'e1',
          kind: 'image',
          path: 'assets/logo.png',
          costUsd: 0.4,
          estimated: false,
          provider: 'imageGen',
          at: 1000,
          ok: true,
        },
      ],
      running: [],
    };
    h.proxy.setAssetSpend(view);
    expect(h.events.at(-1)).toEqual({ type: 'usage', usage: { assets: view } });
    expect(h.proxy.attach().usage.assets).toEqual(view);
    // A later view replaces the whole spend view.
    h.proxy.setAssetSpend({ ...view, entries: [], spentUsd: 0 });
    expect(h.proxy.attach().usage.assets?.entries).toEqual([]);
  });

  it('ProxySnapshotSchema keeps pending[0].choice and usage.assets', async () => {
    const h = harness();
    await h.proxy.start();
    void h.proxy.askChoice(budget, sig());
    h.proxy.setAssetSpend({
      cap: { kind: 'unset' },
      spentUsd: 0,
      entries: [],
      running: [
        {
          id: 'j1',
          kind: 'model3d',
          label: 'chair',
          progress: 0.5,
          startedAt: 1,
        },
      ],
    });
    const snap = h.proxy.attach();
    const parsed = ProxySnapshotSchema.parse(JSON.parse(JSON.stringify(snap)));
    expect(parsed.pending[0]?.choice).toEqual(budget);
    expect(parsed.usage.assets).toEqual(snap.usage.assets);
    for (const cap of [
      { kind: 'off' },
      { kind: 'unlimited' },
      { kind: 'usd', usd: 10 },
    ])
      expect(BudgetCapSchema.parse(cap)).toEqual(cap);
    expect(BudgetCapSchema.safeParse({ kind: 'usd' }).success).toBe(false);
  });
});

describe('SessionProxy model, effort and ultracode', () => {
  const init = (model: string, v = '2.1.119') =>
    sdk({
      type: 'system',
      subtype: 'init',
      model,
      claude_code_version: v,
      slash_commands: [],
      cwd: '/w',
    });
  it('shows the model the CLI reports and the stored pick as not applied', async () => {
    const h = harness({ resume: true, choice: { model: 'claude-sonnet-5-5' } });
    await h.proxy.start();
    h.feed(init('claude-opus-4-7'));
    await flush();
    const a = h.proxy.attach();
    expect(a.model).toBe('claude-opus-4-7');
    expect(a.modelPending).toBe(
      "This session runs Claude Code 2.1.119, which doesn't have Sonnet 5.5. Restart the session to use it.",
    );
    expect(
      h.events.some(
        (e) => e.type === 'meta' && e.modelPending === a.modelPending,
      ),
    ).toBe(true);
  });
  it('has nothing pending when the CLI runs the pick', async () => {
    const h = harness({ choice: { model: 'claude-opus-5-5' } });
    await h.proxy.start();
    h.feed(init('claude-opus-5-5', '2.1.353'));
    await flush();
    expect(h.proxy.attach().modelPending).toBeUndefined();
  });
  it('a pick the CLI accepts clears what was pending', async () => {
    const h = harness({ choice: { model: 'claude-sonnet-5-5' } });
    await h.proxy.start();
    h.feed(init('claude-opus-4-7'));
    await flush();
    await h.proxy.setChoice({ model: 'haiku' });
    expect(h.proxy.attach().modelPending).toBeUndefined();
    expect(h.proxy.attach().model).toBe('haiku');
  });
  it('a model change the CLI refuses is not stored and is said', async () => {
    const h = harness({ choice: { model: 'claude-opus-4-7' } });
    await h.proxy.start();
    (h.query.setModel as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('model not available'),
    );
    await expect(
      h.proxy.setChoice({ model: 'claude-opus-5-5' }),
    ).rejects.toThrow('model not available');
    expect(h.proxy.attach().choice).toEqual({ model: 'claude-opus-4-7' });
    expect(h.deps.saveChoice).not.toHaveBeenCalledWith({
      model: 'claude-opus-5-5',
    });
  });
  it('starts (or resumes) with the stored pick', async () => {
    const h = harness({
      resume: true,
      choice: { model: 'claude-sonnet-5-5', effort: 'max', ultracode: true },
    });
    await h.proxy.start();
    expect(h.options()).toMatchObject({
      model: 'claude-sonnet-5-5',
      effort: 'max',
      settings: { ultracode: true },
    });
    expect(h.proxy.attach().choice).toEqual({
      model: 'claude-sonnet-5-5',
      effort: 'max',
      ultracode: true,
    });
  });
  it('reads the stored pick when it starts (idle-stop and reopen keep it)', async () => {
    const h = harness();
    h.deps.loadChoice = async () => ({
      model: 'claude-haiku-5-5',
      effort: 'low',
    });
    await h.proxy.start();
    expect(h.options()).toMatchObject({
      model: 'claude-haiku-5-5',
      effort: 'low',
    });
    expect(h.proxy.attach().choice).toEqual({
      model: 'claude-haiku-5-5',
      effort: 'low',
    });
  });
  it('back to the default shows the default model name', async () => {
    const h = harness({ choice: { model: 'claude-haiku-5-5' } });
    await h.proxy.start();
    await h.proxy.setChoice({});
    expect(h.proxy.attach().model).toBe('claude-opus-5-5');
  });
  it('with no pick, leaves model and effort to Claude Code', async () => {
    const h = harness();
    await h.proxy.start();
    expect(h.options().model).toBeUndefined();
    expect(h.options().effort).toBeUndefined();
    expect(h.options().settings).toBeUndefined();
  });
  it('a pick applies to the live session and is saved', async () => {
    const h = harness();
    await h.proxy.start();
    const r = await h.proxy.setChoice({
      model: 'claude-opus-5-5',
      effort: 'xhigh',
      ultracode: true,
    });
    expect(r).toEqual({
      choice: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true },
    });
    expect(h.query.setModel).toHaveBeenCalledWith('claude-opus-5-5');
    expect(h.query.applyFlagSettings).toHaveBeenCalledWith({
      effortLevel: 'xhigh',
      ultracode: true,
    });
    expect(h.deps.saveChoice).toHaveBeenCalledWith({
      model: 'claude-opus-5-5',
      effort: 'xhigh',
      ultracode: true,
    });
    expect(h.proxy.attach().choice).toEqual({
      model: 'claude-opus-5-5',
      effort: 'xhigh',
      ultracode: true,
    });
    expect(
      h.events.some((e) => e.type === 'meta' && e.choice?.effort === 'xhigh'),
    ).toBe(true);
  });
  it('only sends what changed', async () => {
    const h = harness({ choice: { model: 'claude-opus-5-5', effort: 'high' } });
    await h.proxy.start();
    await h.proxy.setChoice({ model: 'claude-opus-5-5', effort: 'low' });
    expect(h.query.setModel).not.toHaveBeenCalled();
    expect(h.query.applyFlagSettings).toHaveBeenCalledTimes(1);
    await h.proxy.setChoice({ model: 'claude-haiku-5-5', effort: 'low' });
    expect(h.query.setModel).toHaveBeenCalledWith('claude-haiku-5-5');
    expect(h.query.applyFlagSettings).toHaveBeenCalledTimes(1);
  });
  it('back to the default model resets it', async () => {
    const h = harness({ choice: { model: 'claude-haiku-5-5' } });
    await h.proxy.start();
    await h.proxy.setChoice({});
    expect(h.query.setModel).toHaveBeenCalledWith(undefined);
  });
  it('ultracode the session refuses is turned off, saved off, and said', async () => {
    const h = harness({
      applyFlagSettings: async (s) => {
        if ((s as { ultracode?: boolean }).ultracode === true)
          throw new Error('ultracode is not available for this session');
      },
    });
    await h.proxy.start();
    const r = await h.proxy.setChoice({ effort: 'high', ultracode: true });
    expect(r.choice).toEqual({ effort: 'high', ultracode: false });
    expect(r.refused).toMatch(/Ultracode/);
    expect(h.deps.saveChoice).toHaveBeenLastCalledWith({
      effort: 'high',
      ultracode: false,
    });
  });
  it('ultracode that applies but does not take (get_settings says off) is reported too', async () => {
    const h = harness({
      getSettings: async () => ({
        ultracode: false,
        ultracodeAvailable: false,
      }),
    });
    await h.proxy.start();
    const r = await h.proxy.setChoice({ ultracode: true });
    expect(r.choice.ultracode).toBe(false);
    expect(r.refused).toBeDefined();
  });
  it('overlapping picks apply one after the other, each on top of the last', async () => {
    const h = harness();
    await h.proxy.start();
    await Promise.all([
      h.proxy.setChoice({ model: 'claude-opus-5-5' }),
      h.proxy.setChoice({ model: 'claude-opus-5-5', effort: 'high' }),
    ]);
    expect(h.query.setModel).toHaveBeenCalledTimes(1);
    expect(h.proxy.attach().choice).toEqual({
      model: 'claude-opus-5-5',
      effort: 'high',
    });
  });
  it('a failed effort change still records the model that did change, then throws', async () => {
    const h = harness({
      applyFlagSettings: async () => {
        throw new Error('bad effort');
      },
    });
    await h.proxy.start();
    await expect(
      h.proxy.setChoice({ model: 'claude-haiku-5-5', effort: 'max' }),
    ).rejects.toThrow('bad effort');
    expect(h.proxy.attach().choice).toEqual({ model: 'claude-haiku-5-5' });
    expect(h.deps.saveChoice).toHaveBeenLastCalledWith({
      model: 'claude-haiku-5-5',
    });
  });
  it('a pick that cannot be saved still applies and says it was not kept', async () => {
    const h = harness();
    h.deps.saveChoice = async () => {
      throw new Error('disk full');
    };
    await h.proxy.start();
    const r = await h.proxy.setChoice({ effort: 'low' });
    expect(r.choice).toEqual({ effort: 'low' });
    expect(h.proxy.attach().choice).toEqual({ effort: 'low' });
    expect(h.proxy.attach().warning).toMatch(/not be saved/);
  });
  it('lists the models Claude Code offers with their effort levels', async () => {
    const h = harness();
    await h.proxy.start();
    expect(await h.proxy.models()).toEqual([
      {
        value: 'default',
        displayName: 'Default (recommended)',
        description: 'Opus 5.5',
        resolvedModel: 'claude-opus-5-5',
        effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        value: 'haiku',
        displayName: 'Haiku',
        description: 'Fast',
        effortLevels: [],
      },
    ]);
  });
});

it('toggles a known Claude server and refreshes its status', async () => {
  const h = harness();
  let enabled = true;
  h.query.mcpServerStatus = async () => [
    {
      name: 'notes',
      status: enabled ? 'connected' : 'disabled',
      config: { command: 'secret' },
    },
  ];
  h.query.toggleMcpServer = async (_name, value) => {
    enabled = value;
  };
  await h.proxy.start();
  await expect(
    h.proxy.agentSettings({
      section: 'mcp',
      change: { id: 'unknown', enabled: false },
    }),
  ).rejects.toThrow('Server unavailable');
  expect(
    await h.proxy.agentSettings({
      section: 'mcp',
      change: { id: 'notes', enabled: false },
    }),
  ).toEqual([{ name: 'notes', detail: 'disabled', enabled: false }]);
});

describe('Claude interactive requests and outcomes', () => {
  it('answers a typed form privately and handles cancellation', async () => {
    const h = harness();
    await h.proxy.start();
    const elicit = h.options().onElicitation;
    if (!elicit) throw new Error('Missing callback');
    const c = new AbortController();
    const pending = elicit(
      {
        serverName: 'notes',
        message: 'Sign in',
        requestedSchema: {
          properties: {
            token: { type: 'string', format: 'password' },
            size: { type: 'integer', minimum: 1 },
          },
          required: ['size', 'token'],
        },
      },
      { signal: c.signal, requestId: 'form' },
    );
    const id = h.proxy.attach().pending[0].id;
    expect(
      h.proxy.answer(id, { behavior: 'allow', answers: { size: '0' } }),
    ).toEqual({ ok: false });
    expect(
      h.proxy.answer(id, {
        behavior: 'allow',
        answers: { token: 'private-test-value', size: '3' },
      }),
    ).toEqual({ ok: true });
    expect(await pending).toEqual({
      action: 'accept',
      content: { token: 'private-test-value', size: 3 },
    });
    expect(JSON.stringify([h.events, h.proxy.attach()])).not.toContain(
      'private-test-value',
    );
    const link = elicit(
      {
        serverName: 'notes',
        mode: 'url',
        message: 'Log in',
        url: 'https://example.com/login',
      },
      { signal: c.signal, requestId: 'url' },
    );
    c.abort();
    expect(await link).toEqual({ action: 'cancel' });
    expect(h.proxy.attach().pending).toHaveLength(0);
  });
  it('keeps lost writes visible across reattach and resets only the transcript', async () => {
    const h = harness();
    await h.proxy.start();
    h.feed(
      sdk({
        type: 'system',
        subtype: 'session_writes_lost',
        lost: ['transcript'],
        error_code: 'ENOSPC',
      }),
    );
    await flush();
    expect(h.proxy.attach().warning).toMatch(/transcript/);
    expect(h.proxy.attach().items.length).toBeGreaterThan(0);
    h.feed(sdk({ type: 'conversation_reset', new_conversation_id: 'next' }));
    await flush();
    expect(h.proxy.attach().items).toEqual([]);
    expect(h.events).toContainEqual({ type: 'reset' });
  });
});

describe('Claude spending limits', () => {
  it('applies only at process launch and reports both active and next limits', async () => {
    let amount: number | null = null;
    const store = {
      read: async () => amount,
      save: async (usd: number | null) => {
        amount = usd;
      },
    };
    const first = harness();
    first.deps.claudeLimit = store;
    await first.proxy.start();
    expect(first.options()).not.toHaveProperty('maxBudgetUsd');
    expect(
      (
        await first.proxy.agentSettings({
          section: 'permissions',
          action: { kind: 'claudeLimit', usd: 3.5 },
        })
      )[0],
    ).toMatchObject({
      nextLimitUsd: 3.5,
      detail: 'Current process · No limit · Next launch · $3.5',
    });
    expect(first.options()).not.toHaveProperty('maxBudgetUsd');
    const next = harness();
    next.deps.claudeLimit = store;
    await next.proxy.start();
    expect(next.options().maxBudgetUsd).toBe(3.5);
    const rows = await next.proxy.agentSettings({
      section: 'permissions',
      action: { kind: 'claudeLimit', usd: null },
    });
    expect(rows[0].nextLimitUsd).toBeNull();
    expect(next.options().maxBudgetUsd).toBe(3.5);
    expect(next.deps.saveChoice).not.toHaveBeenCalled();
  });
});

it('drains the active turn on upgrade without dispatching the next queued message', async () => {
  const h = harness();
  await h.proxy.start();
  await h.proxy.send('active');
  await h.proxy.send('queued');
  let drained = false;
  const finish = h.proxy.prepareUpgrade().then(() => {
    drained = true;
  });
  await flush();
  expect(drained).toBe(false);
  h.feed(result());
  await finish;
  expect(h.proxy.attach().queued).toEqual(['queued']);
});

it('keeps a queued goal edit separate until dispatched and follows Claude completion', async () => {
  const h = harness();
  await h.proxy.start();
  await h.proxy.send('/goal First');
  expect(await h.proxy.send('/goal Second\nwith details')).toEqual({
    queued: true,
  });
  expect(h.proxy.attach().goal).toBe('First');
  h.feed(result());
  await flush();
  expect(ProxySnapshotSchema.parse(h.proxy.attach()).goal).toBe(
    'Second\nwith details',
  );
  h.feed(sdk({ type: 'active_goal', value: { condition: 'Revised' } }));
  await flush();
  expect(h.proxy.attach().goal).toBe('Revised');
  h.feed(sdk({ type: 'active_goal', value: null }));
  await flush();
  expect(h.proxy.attach().goal).toBeUndefined();
  expect(h.events).toContainEqual({ type: 'goal', objective: null });
});

it('restores the latest Claude goal command on resume and honors clear', async () => {
  const history = ['Original', 'Revised'].map((objective, i) => ({
    type: 'user',
    uuid: 'goal-' + String(i),
    session_id: 's',
    parent_tool_use_id: null,
    parent_agent_id: null,
    message: {
      role: 'user',
      content: `<command-name>/goal</command-name>\n<command-message>goal</command-message>\n<command-args>${objective}</command-args>`,
    },
  })) as SessionMessage[];
  const h = harness({ resume: true, history });
  await h.proxy.start();
  expect(h.proxy.attach().goal).toBe('Revised');
  await h.proxy.send('/goal clear');
  expect(h.proxy.attach().goal).toBeUndefined();
});

describe('Claude plan usage', () => {
  it('reads plan windows without a turn or transcript scan and refreshes after a minute', async () => {
    const h = harness({ resume: true });
    const read = vi.fn(async () => ({
      rate_limits: {
        five_hour: { utilization: 0.5, resets_at: 'invalid' },
        seven_day: {
          utilization: 42,
          utilization_precise: 42.3,
          resets_at: '2026-12-26T12:00:00Z',
        },
      },
    }));
    h.query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET = read;
    await h.proxy.start();
    await flush();
    expect(read).toHaveBeenCalledWith({ skipBehaviors: true });
    expect(h.proxy.attach().usage).toEqual({
      fiveHourPct: 0.5,
      weekPct: 42.3,
      weekResetsAt: Date.parse('2026-12-26T12:00:00Z') / 1000,
    });
    await h.proxy.send('first');
    h.feed(result());
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
    h.advance(61000);
    await h.proxy.send('next');
    h.feed(result());
    await flush();
    expect(read).toHaveBeenCalledTimes(2);
  });
  it('preserves a newer live window while a slow read fills in the other one', async () => {
    const h = harness();
    let finish!: (v: unknown) => void;
    h.query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    await h.proxy.start();
    h.feed(
      sdk({
        type: 'rate_limit_event',
        rate_limit_info: {
          status: 'allowed',
          rateLimitType: 'seven_day',
          utilization: 0.7,
        },
      }),
    );
    await flush();
    finish({
      rate_limits: {
        seven_day: { utilization: 55 },
        five_hour: { utilization: 0 },
      },
    });
    await flush();
    expect(h.proxy.attach().usage).toMatchObject({
      weekPct: 70,
      fiveHourPct: 0,
    });
  });
  it('keeps chat and cost updates working when the CLI rejects the usage read', async () => {
    const h = harness();
    h.query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET =
      async () => {
        throw new Error('unsupported');
      };
    await h.proxy.start();
    await h.proxy.send('hello');
    h.feed(result({ total_cost_usd: 1.23 }));
    await flush();
    expect(h.proxy.attach().usage.costUsd).toBe(1.23);
  });
});
