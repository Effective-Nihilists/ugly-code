import { describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import {
  CODEX_HISTORY_TURNS,
  CODEX_SLASH_COMMANDS,
  CODEX_TURNS_UNKNOWN,
  CodexSessionProxy,
  ERROR_EXIT_MS,
  IDLE_STOP_MS,
  type CodexProxyDeps,
} from '../../../client/harness/codex/CodexSessionProxy';
import type {
  AppServer,
  ServerRequestHandler,
} from '../../../client/harness/codex/appServer';
import type { RequestId } from '../../../client/harness/codex/protocol';
import { ProxySnapshotSchema } from '../../../shared/harness/schemas';
import type { SessionChoice } from '../../../shared/harness/sessionChoice';
import type {
  ChatItem,
  ProxyEvent,
  ProxyState,
} from '../../../shared/harness/types';

const CWD = '/repo';
const THREAD = '019b0000-0000-7000-8000-000000000001';
const PAGE = 'aaaaaaaa-1111-4222-8333-444444444444';
/** The fake server's largest thread/turns/list page. */
const TURN_PAGE_CAP = 7;

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise<void>((r) => setTimeout(r, 0));
};

type Handler = (params: unknown) => unknown;

/** A scripted `codex app-server`: canned results per method, notifications and server requests on demand. */
class FakeAppServer implements AppServer {
  calls: { method: string; params: unknown }[] = [];
  results = new Map<string, Handler>();
  private notes = new Set<(m: string, p: unknown) => void>();
  private handlers = new Map<string, ServerRequestHandler>();
  private exits = new Set<(code: number | null, tail: string) => void>();
  exited = false;
  closed = false;
  turnsListFails = false;
  private nextTurn = 1;

  constructor(turns: unknown[] = []) {
    const thread = (id: string, t: unknown[] = []) => ({
      thread: { id, turns: t, cliVersion: '0.179.0' },
      model: 'gpt-5.5-codex',
    });
    this.results.set('thread/inject_items', () => ({}));
    this.results.set('thread/start', () => thread(THREAD));
    // excludeTurns: history comes from thread/turns/list.
    this.results.set('thread/resume', () => thread(THREAD));
    // Pages of at most TURN_PAGE_CAP turns whatever the asked limit, like the
    // real server; the cursor is the offset into the sorted list.
    this.results.set('thread/turns/list', (params) => {
      if (this.turnsListFails) throw new Error('rollout unreadable');
      const p = params as {
        cursor?: string | null;
        limit?: number;
        sortDirection?: 'asc' | 'desc';
        itemsView?: string;
      };
      const size = Math.min(p.limit ?? TURN_PAGE_CAP, TURN_PAGE_CAP);
      const sorted =
        p.sortDirection === 'asc'
          ? (turns as { items?: unknown[] }[])
          : [...(turns as { items?: unknown[] }[])].reverse();
      const start = p.cursor ? Number(p.cursor) : 0;
      const data = sorted
        .slice(start, start + size)
        .map((t) => (p.itemsView === 'notLoaded' ? { ...t, items: [] } : t));
      return {
        data,
        nextCursor: start + size < sorted.length ? String(start + size) : null,
        backwardsCursor: null,
      };
    });
    this.results.set('thread/fork', () => thread('thr-fork'));
    this.results.set('turn/start', () => ({
      turn: { id: `turn-${String(this.nextTurn++)}`, status: 'inProgress' },
    }));
    this.results.set('turn/interrupt', () => ({}));
    this.results.set('thread/compact/start', () => ({}));
    this.results.set('review/start', () => ({
      turn: { id: 'turn-review', status: 'inProgress' },
      reviewThreadId: THREAD,
    }));
    this.results.set('model/list', () => ({
      data: [
        {
          id: 'gpt-5.5-codex',
          displayName: 'GPT-5.5 Codex',
          description: 'Default',
          supportedReasoningEfforts: [
            { reasoningEffort: 'minimal' },
            { reasoningEffort: 'low' },
            { reasoningEffort: 'high' },
            { reasoningEffort: 'turbo' },
          ],
        },
        {
          id: 'gpt-mini',
          displayName: 'Mini',
          supportedReasoningEfforts: [{ reasoningEffort: 'low' }],
        },
        { id: 'secret', hidden: true, supportedReasoningEfforts: [] },
      ],
    }));
  }

  request(method: string, params?: unknown): Promise<unknown> {
    this.calls.push({ method, params });
    const r = this.results.get(method);
    if (!r) return Promise.reject(new Error(`no fake for ${method}`));
    try {
      return Promise.resolve(r(params));
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
  }
  async call<S extends z.ZodType>(
    method: string,
    params: unknown,
    schema: S,
  ): Promise<z.output<S>> {
    return schema.parse(await this.request(method, params));
  }
  notify(): void {
    /* initialized */
  }
  onNotification(cb: (m: string, p: unknown) => void): () => void {
    this.notes.add(cb);
    return () => this.notes.delete(cb);
  }
  onServerRequest(method: string, h: ServerRequestHandler): () => void {
    this.handlers.set(method, h);
    return () => this.handlers.delete(method);
  }
  initialize() {
    return Promise.resolve({ userAgent: 'codex' });
  }
  onExit(cb: (code: number | null, tail: string) => void): () => void {
    this.exits.add(cb);
    return () => this.exits.delete(cb);
  }
  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
  stderrTail(): string {
    return '';
  }

  // ---- scripting ----
  note(method: string, params: unknown): void {
    for (const cb of this.notes) cb(method, params);
  }
  ask(method: string, params: unknown, id: RequestId): Promise<unknown> {
    const h = this.handlers.get(method);
    if (!h) throw new Error(`no handler for ${method}`);
    return Promise.resolve(h(params, id));
  }
  die(code: number, tail: string): void {
    this.exited = true;
    for (const cb of this.exits) cb(code, tail);
  }
  callsOf(method: string): unknown[] {
    return this.calls.filter((c) => c.method === method).map((c) => c.params);
  }
}

function harness(
  o: {
    shellInstructions?: string;
    dynamicTools?: CodexProxyDeps['dynamicTools'];
    resume?: boolean;
    turns?: unknown[];
    choice?: SessionChoice;
    snapshot?: (t: number) => Promise<boolean>;
    snapshotTurns?: number[];
    ends?: { turn: number; paths: string[] }[];
    developerInstructions?: () => Promise<string | undefined>;
  } = {},
) {
  let clock = 1000;
  const app = new FakeAppServer(o.turns);
  const events: ProxyEvent[] = [];
  const taskSnaps: { state: ProxyState; pending: number }[] = [];
  const log: string[] = [];
  const saved: { id: string; c: SessionChoice }[] = [];
  const loaded: string[] = [];
  const deps: CodexProxyDeps = {
    appServer: () => app,
    shellInstructions: o.shellInstructions,
    ...(o.dynamicTools ? { dynamicTools: o.dynamicTools } : {}),
    ...(o.developerInstructions
      ? { developerInstructions: o.developerInstructions }
      : {}),
    snapshotTurns: () => Promise.resolve(o.snapshotTurns ?? []),
    historyTurnEnds: () => Promise.resolve(o.ends ?? []),
    snapshot: async (id, t) => {
      log.push(`snap:${id}:${String(t)}`);
      return o.snapshot ? o.snapshot(t) : true;
    },
    snapshotEnd: async (id, t) => {
      log.push(`end:${id}:${String(t)}`);
      return [`/repo/f${String(t)}.ts`];
    },
    restore: async (id, t) => {
      log.push(`restore:${id}:${String(t)}`);
      return { restored: [], deleted: [], skipped: [] } as never;
    },
    undoPreview: () => Promise.resolve({} as never),
    listRecoveries: () => Promise.resolve([]),
    restoreRecovery: () => Promise.resolve({} as never),
    emit: (e) => events.push(e),
    setTaskSnapshot: (s) => taskSnaps.push(s),
    now: () => clock,
    loadChoice: async (id) => {
      loaded.push(id);
      return o.choice ?? {};
    },
    saveChoice: async (id, c) => {
      saved.push({ id, c });
    },
  };
  const proxy = new CodexSessionProxy(
    {
      sessionId: o.resume ? THREAD : PAGE,
      cwd: CWD,
      resume: o.resume === true,
      cliPath: '/Users/x/.local/bin/codex',
    },
    deps,
  );
  return {
    app,
    deps,
    proxy,
    events,
    taskSnaps,
    log,
    saved,
    loaded,
    advance: (ms: number) => {
      clock += ms;
    },
    now: () => clock,
  };
}

type H = ReturnType<typeof harness>;

const userItem = (id: string, text: string) => ({
  type: 'userMessage',
  id,
  content: [{ type: 'text', text }],
});

/** Codex runs one turn: started, the user's message, a reply, completed. */
function runTurn(h: H, turnId: string, reply = 'done'): void {
  h.app.note('turn/started', {
    threadId: THREAD,
    turn: { id: turnId, status: 'inProgress' },
  });
  h.app.note('item/completed', {
    threadId: THREAD,
    turnId,
    item: userItem(`u-${turnId}`, 'hi'),
  });
  h.app.note('item/completed', {
    threadId: THREAD,
    turnId,
    item: { type: 'agentMessage', id: `a-${turnId}`, text: reply },
  });
}

function complete(h: H, turnId: string, status = 'completed'): void {
  h.app.note('turn/completed', {
    threadId: THREAD,
    turn: { id: turnId, status },
  });
}

const items = (h: H): ChatItem[] => h.proxy.attach().items;
const metas = (h: H) =>
  h.events.filter(
    (e): e is Extract<ProxyEvent, { type: 'meta' }> => e.type === 'meta',
  );

describe('CodexSessionProxy start', () => {
  it('recovers a missing prompt and reply before going idle', async () => {
    const h = harness();
    await h.proxy.start();
    h.app.results.set('thread/turns/list', () => ({
      data: [
        {
          id: 't1',
          status: 'completed',
          items: [
            userItem('u', 'What is left?'),
            { type: 'agentMessage', id: 'a', text: 'Done' },
          ],
        },
      ],
      nextCursor: null,
    }));
    h.app.note('turn/started', {
      threadId: THREAD,
      turn: { id: 't1', status: 'inProgress' },
    });
    complete(h, 't1');
    await flush();
    expect(items(h).map((i) => i.kind)).toEqual([
      'user',
      'assistant',
      'turnEnd',
    ]);
  });

  it('waits for a previous writer to exit when resuming after reload', async () => {
    const h = harness({ resume: true, turns: [] });
    let attempts = 0;
    h.app.results.set('thread/resume', () => {
      if (++attempts === 1)
        throw new Error('thread ' + THREAD + ' already has an active writer');
      return { thread: { id: THREAD, turns: [] } };
    });
    await h.proxy.start();
    expect(attempts).toBe(2);
    expect(h.app.callsOf('thread/start')).toHaveLength(0);
  });

  it('starts a new thread and reports its id instead of the page id', async () => {
    const h = harness();
    await h.proxy.start();
    expect(h.app.callsOf('thread/start')).toEqual([{ cwd: CWD }]);
    // Ruling 3: no approval policy or sandbox.
    const snap = h.proxy.attach();
    expect(ProxySnapshotSchema.safeParse(snap).success).toBe(true);
    expect(snap.sessionId).toBe(THREAD);
    expect(snap.harness).toBe('codex');
    expect(snap.slashCommands).toEqual(CODEX_SLASH_COMMANDS);
    expect(snap.model).toBe('gpt-5.5-codex');
    expect(snap.cliVersion).toBe('0.179.0');
    expect(h.proxy.status()).toEqual({
      state: 'idle',
      pending: 0,
      sessionId: THREAD,
    });
    expect(metas(h)[0]).toMatchObject({
      sessionId: THREAD,
      slashCommands: CODEX_SLASH_COMMANDS,
    });
    // The pick is the thread's, not the placeholder's.
    expect(h.loaded).toEqual([THREAD]);
    expect(h.taskSnaps.at(-1)).toEqual({
      state: 'idle',
      pending: 0,
      taskAlias: THREAD,
    });
  });

  it('refuses a bare codex name', async () => {
    const app = new FakeAppServer();
    const p = new CodexSessionProxy(
      { sessionId: PAGE, cwd: CWD, resume: false, cliPath: 'codex' },
      {
        appServer: () => app,
        now: () => 0,
      } as unknown as CodexProxyDeps,
    );
    await expect(p.start()).rejects.toThrow(/full path/);
  });

  it('resumes a thread with its history, turn numbers and snapshot paths', async () => {
    const turns = [
      {
        id: 'h1',
        status: 'completed',
        items: [
          userItem('u1', 'first'),
          { type: 'agentMessage', id: 'a1', text: 'one' },
        ],
      },
      {
        id: 'h2',
        status: 'completed',
        items: [
          userItem('u2', 'second'),
          { type: 'agentMessage', id: 'a2', text: 'two' },
        ],
      },
    ];
    const h = harness({
      resume: true,
      turns,
      snapshotTurns: [2],
      ends: [{ turn: 2, paths: ['/repo/x.ts'] }],
    });
    await h.proxy.start();
    expect(h.app.callsOf('thread/resume')).toEqual([
      { threadId: THREAD, cwd: CWD, excludeTurns: true },
    ]);
    const snap = h.proxy.attach();
    expect(snap.turn).toBe(2);
    expect(h.proxy.codexTurnId(1)).toBe('h1');
    expect(h.proxy.codexTurnId(2)).toBe('h2');
    const ends = snap.items.filter((i) => i.kind === 'turnEnd');
    expect(ends).toEqual([
      { kind: 'turnEnd', id: 'turnEnd-1', turn: 1, paths: [], undoable: false },
      { kind: 'turnEnd', id: 'turnEnd-2', turn: 2, paths: ['/repo/x.ts'] },
    ]);
    // The next turn is 3 and snapshots under the thread id.
    await h.proxy.send('third');
    expect(h.log).toContain(`snap:${THREAD}:3`);
  });

  it('shows only the last turns of a long thread, numbered by their place in it', async () => {
    const n = CODEX_HISTORY_TURNS + 12;
    const turns = Array.from({ length: n }, (_, i) => ({
      id: `h${String(i + 1)}`,
      status: 'completed',
      items: [
        userItem(`u${String(i + 1)}`, `prompt ${String(i + 1)}`),
        { type: 'agentMessage', id: `a${String(i + 1)}`, text: 'ok' },
      ],
    }));
    const h = harness({ resume: true, turns });
    await h.proxy.start();
    const snap = h.proxy.attach();
    expect(snap.turn).toBe(n);
    expect(snap.warning).toBeUndefined();
    // Every turn id is known (fork and undo number by them)...
    expect(h.proxy.codexTurnId(1)).toBe('h1');
    expect(h.proxy.codexTurnId(13)).toBe('h13');
    expect(h.proxy.codexTurnId(n)).toBe(`h${String(n)}`);
    // ...but only the last CODEX_HISTORY_TURNS turns' items are shown.
    const users = snap.items.filter((i) => i.kind === 'user');
    expect(users).toHaveLength(CODEX_HISTORY_TURNS);
    expect(snap.earlier).toBe(true);
    const older = await h.proxy.history('u13', false);
    expect(older.items[0]).toMatchObject({ turn: 3, id: 'u3' });
    expect(older.more).toBe(true);
    const first = await h.proxy.history('u3', false);
    expect(first.items[0]).toMatchObject({ turn: 1, id: 'u1' });
    expect(first.more).toBe(false);
    expect(h.proxy.attach().items).toEqual(snap.items);
    expect(users[0]).toMatchObject({ id: 'u13', turn: 13 });
    expect(users.at(-1)).toMatchObject({ id: `u${String(n)}`, turn: n });
    expect(snap.items.some((i) => i.id === 'u12')).toBe(false);
    // Ids are listed without items; items come in a newest-first page.
    const lists = h.app.callsOf('thread/turns/list') as {
      itemsView: string;
      sortDirection: string;
    }[];
    expect(lists.filter((l) => l.itemsView === 'notLoaded').length).toBe(
      Math.ceil(n / TURN_PAGE_CAP),
    );
    expect(
      lists
        .filter((l) => l.itemsView !== 'notLoaded')
        .every((l) => l.sortDirection === 'desc' && l.itemsView === 'full'),
    ).toBe(true);
    await h.proxy.send('next');
    expect(h.log).toContain(`snap:${THREAD}:${String(n + 1)}`);
  });

  it('keeps sub-agent cards from history and a running last turn', async () => {
    const turns = [
      { id: 'h1', status: 'completed', items: [userItem('u1', 'one')] },
      {
        id: 'h2',
        status: 'inProgress',
        items: [
          userItem('u2', 'spawn one'),
          {
            type: 'collabAgentToolCall',
            id: 'spawn',
            tool: 'spawnAgent',
            status: 'completed',
            receiverThreadIds: ['sub-1'],
            prompt: 'Look around',
            agentsStates: { 'sub-1': { status: 'running' } },
          },
        ],
      },
    ];
    const h = harness({ resume: true, turns });
    await h.proxy.start();
    const card = h.proxy.attach().items.find((i) => i.kind === 'subagent');
    expect(card).toMatchObject({ id: 'spawn:sub-1', turn: 2 });
    h.app.note('item/completed', {
      threadId: 'sub-1',
      turnId: 'sub-turn',
      item: { type: 'agentMessage', id: 'sa', text: 'looking' },
    });
    expect(h.proxy.subagent('spawn:sub-1').items).toHaveLength(1);
    // The last turn still runs: a new prompt waits for it.
    expect(await h.proxy.send('more')).toEqual({ queued: true });
  });

  it('opens with a warning when the history cannot be loaded', async () => {
    const h = harness({ resume: true, turns: [] });
    h.app.turnsListFails = true;
    await h.proxy.start();
    const snap = h.proxy.attach();
    expect(snap.state).toBe('idle');
    expect(snap.items).toEqual([]);
    expect(snap.warning).toMatch(/Earlier messages could not be loaded/);
    expect(snap.warning).toMatch(/rollout unreadable/);
    await h.proxy.send('hi');
    expect(h.app.callsOf('turn/start')).toHaveLength(1);
  });

  it.each([false, true])(
    'passes shell instructions without losing fork context (resume=%s)',
    async (resume) => {
      const h = harness({
        resume,
        turns: [],
        shellInstructions: 'Use Bash',
        developerInstructions: async () => 'Stay in /f',
      });
      await h.proxy.start();
      expect(
        h.app.callsOf(resume ? 'thread/resume' : 'thread/start')[0],
      ).toMatchObject({
        developerInstructions: resume ? 'Stay in /f\n\nUse Bash' : 'Use Bash',
      });
    },
  );

  it('resumes an active fork with its "stay in your folder" note as developer instructions', async () => {
    const note = vi.fn(async () => 'This session is a fork. Work only in /f.');
    const h = harness({ resume: true, turns: [], developerInstructions: note });
    await h.proxy.start();
    expect(h.app.callsOf('thread/resume')).toEqual([
      {
        threadId: THREAD,
        cwd: CWD,
        excludeTurns: true,
        developerInstructions: 'This session is a fork. Work only in /f.',
      },
    ]);
    // Not a fork: nothing extra is sent.
    const plain = harness({
      resume: true,
      turns: [],
      developerInstructions: async () => undefined,
    });
    await plain.proxy.start();
    expect(plain.app.callsOf('thread/resume')[0]).not.toHaveProperty(
      'developerInstructions',
    );
    // A new session is never a fork: the lookup is not even made.
    const fresh = vi.fn(async () => 'x');
    const n = harness({ developerInstructions: fresh });
    await n.proxy.start();
    expect(fresh).not.toHaveBeenCalled();
    expect(n.app.callsOf('thread/start')[0]).not.toHaveProperty(
      'developerInstructions',
    );
  });

  it('with uncounted turns it takes no snapshots and refuses undo and fork', async () => {
    const h = harness({ resume: true, turns: [] });
    h.app.turnsListFails = true;
    await h.proxy.start();
    const snap = h.proxy.attach();
    expect(snap.noFork).toBe(CODEX_TURNS_UNKNOWN);
    expect(snap.warning).toContain(CODEX_TURNS_UNKNOWN);
    // Our turn 1 may be the thread's 40th: no turn-1 snapshot or end ref is written.
    await h.proxy.send('hi');
    runTurn(h, 'turn-1');
    complete(h, 'turn-1');
    await flush();
    // A turn Codex starts by itself is not snapshotted either.
    runTurn(h, 'turn-own');
    complete(h, 'turn-own');
    await flush();
    expect(h.log).toEqual([]);
    const ends = items(h).filter((i) => i.kind === 'turnEnd');
    expect(
      ends.map((e) => [e.turn, e.kind === 'turnEnd' && e.undoable]),
    ).toEqual([
      [1, false],
      [2, false],
    ]);
    await expect(h.proxy.undoTurn(1)).rejects.toThrow(CODEX_TURNS_UNKNOWN);
    await expect(h.proxy.undoPreview(1)).rejects.toThrow(CODEX_TURNS_UNKNOWN);
    await expect(h.proxy.fork(1)).rejects.toThrow(CODEX_TURNS_UNKNOWN);
    expect(h.app.callsOf('thread/fork')).toEqual([]);
  });

  it('a counted history leaves fork and snapshots on', async () => {
    const h = harness({ resume: true, turns: [] });
    await h.proxy.start();
    expect(h.proxy.attach().noFork).toBeUndefined();
    await h.proxy.send('hi');
    expect(h.log).toEqual([`snap:${THREAD}:1`]);
  });
});

describe('CodexSessionProxy turns', () => {
  it('keeps full access local to a live Codex session and restores its original policy', async () => {
    const h = harness();
    const sandbox = { type: 'readOnly', networkAccess: false };
    h.app.results.set('thread/start', () => ({
      thread: { id: THREAD, turns: [] },
      sandbox,
      approvalPolicy: 'on-request',
    }));
    await h.proxy.start();
    expect(h.proxy.attach().codexPermissions).toEqual({
      sandbox: 'readOnly',
      approval: 'on-request',
    });
    expect(h.proxy.attach().codexFullAccess).toBe(false);
    h.proxy.setFullAccess(true);
    expect(metas(h).at(-1)?.codexFullAccess).toBe(true);
    await h.proxy.send('hello');
    expect(h.app.callsOf('turn/start')[0]).toMatchObject({
      approvalPolicy: 'never',
      sandboxPolicy: { type: 'dangerFullAccess' },
    });
    expect(h.proxy.attach().codexTurnFullAccess).toBe(true);
    h.proxy.setFullAccess(false);
    expect(h.proxy.attach().codexTurnFullAccess).toBe(true);
    expect(h.proxy.attach().codexFullAccess).toBe(false);
    runTurn(h, 'turn-1');
    complete(h, 'turn-1');
    await flush();
    await expect(h.proxy.send('/review')).rejects.toThrow(/restore/);
    await h.proxy.send('again');
    expect(h.app.callsOf('turn/start')[1]).toMatchObject({
      approvalPolicy: 'on-request',
      sandboxPolicy: sandbox,
    });
  });

  it('constrains a full-access default and prevents slash commands inheriting the previous policy', async () => {
    const h = harness();
    h.app.results.set('thread/start', () => ({
      thread: { id: THREAD, turns: [] },
      sandbox: { type: 'dangerFullAccess' },
      approvalPolicy: 'never',
    }));
    await h.proxy.start();
    h.proxy.setPermission('readOnly');
    await expect(h.proxy.send('/review')).rejects.toThrow(/restore/);
    await h.proxy.send('inspect');
    expect(h.app.callsOf('turn/start')[0]).toMatchObject({
      approvalPolicy: 'on-request',
      sandboxPolicy: { type: 'readOnly', networkAccess: false },
    });
    runTurn(h, 'turn-1');
    complete(h, 'turn-1');
    await flush();
    h.proxy.setPermission('workspaceWrite');
    await h.proxy.send('edit');
    expect(h.app.callsOf('turn/start')[1]).toMatchObject({
      approvalPolicy: 'on-request',
      sandboxPolicy: {
        type: 'workspaceWrite',
        networkAccess: false,
        writableRoots: [],
        excludeTmpdirEnvVar: true,
        excludeSlashTmp: true,
      },
    });
  });

  it('locks permissions before snapshotting and protects queued messages', async () => {
    const h = harness();
    h.app.results.set('thread/start', () => ({
      thread: { id: THREAD, turns: [] },
      sandbox: { type: 'readOnly', networkAccess: false },
      approvalPolicy: 'on-request',
    }));
    await h.proxy.start();
    const sending = h.proxy.send('first');
    h.proxy.setFullAccess(true);
    await sending;
    expect(h.app.callsOf('turn/start')[0]).not.toHaveProperty('sandboxPolicy');
    runTurn(h, 'turn-1');
    complete(h, 'turn-1');
    await flush();
    await h.proxy.send('second');
    expect(h.app.callsOf('turn/start')[1]).toMatchObject({
      sandboxPolicy: { type: 'dangerFullAccess' },
    });
    h.proxy.setFullAccess(false);
    await h.proxy.send('queued');
    expect(() => h.proxy.setFullAccess(true)).toThrow(/queued/);
  });

  it('clears a retry notice on resumed output for active and reconnecting viewers', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('hello');
    h.app.note('error', {
      threadId: THREAD,
      turnId: 'turn-1',
      error: { message: 'Reconnecting…' },
      willRetry: true,
    });
    expect(h.proxy.attach().warning).toContain('retrying');
    h.app.note('item/completed', {
      threadId: THREAD,
      turnId: 'turn-1',
      item: { type: 'agentMessage', id: 'a', text: 'Back online' },
    });
    expect(h.proxy.attach().warning).toBeUndefined();
    expect(h.events).toContainEqual({ type: 'warning', text: '' });
  });

  it('ignores a retry arriving after the turn is idle, preserving unrelated warnings', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('hello');
    runTurn(h, 'turn-1');
    complete(h, 'turn-1');
    await flush();
    expect(h.proxy.status().state).toBe('idle');
    h.app.note('warning', {
      threadId: THREAD,
      message: 'Review your configuration',
    });
    h.app.note('error', {
      threadId: THREAD,
      turnId: 'turn-1',
      error: { message: 'Reconnecting…' },
      willRetry: true,
    });
    expect(h.proxy.attach().warning).toBe('Review your configuration');
  });

  it('snapshots, starts the turn, and ends it with a turnEnd row', async () => {
    const h = harness();
    await h.proxy.start();
    expect(await h.proxy.send('hello')).toEqual({ queued: false });
    expect(h.log).toEqual([`snap:${THREAD}:1`]);
    expect(h.app.callsOf('turn/start')).toEqual([
      {
        threadId: THREAD,
        input: [{ type: 'text', text: 'hello', text_elements: [] }],
      },
    ]);
    expect(h.proxy.status().state).toBe('running');
    expect(h.proxy.codexTurnId(1)).toBe('turn-1');
    runTurn(h, 'turn-1');
    complete(h, 'turn-1');
    await flush();
    expect(h.log).toEqual([`snap:${THREAD}:1`, `end:${THREAD}:1`]);
    expect(items(h)).toEqual([
      { kind: 'user', id: 'u-turn-1', turn: 1, text: 'hi' },
      { kind: 'assistant', id: 'a-turn-1', turn: 1, text: 'done' },
      { kind: 'turnEnd', id: 'turnEnd-1', turn: 1, paths: ['/repo/f1.ts'] },
    ]);
    expect(h.proxy.status().state).toBe('idle');
    expect(h.proxy.lastTurnEndedAt()).toBe(h.now());
  });

  it('steers the selected queued message once even if the turn ends before acknowledgement', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('first');
    runTurn(h, 'turn-1');
    await h.proxy.send('later');
    const stale = h.proxy.attach().steerToken!;
    await h.proxy.send('now');
    await expect(h.proxy.steerQueued(0, stale)).rejects.toThrow(/changed/);
    let ack!: () => void;
    h.app.results.set(
      'turn/steer',
      () =>
        new Promise((resolve) => {
          ack = () => resolve({ turnId: 'turn-1' });
        }),
    );
    const token = h.proxy.attach().steerToken!;
    const steering = h.proxy.steerQueued(1, token);
    await expect(h.proxy.steerQueued(1, token)).rejects.toThrow(/changed/);
    expect(h.app.callsOf('turn/steer')).toEqual([
      {
        threadId: THREAD,
        expectedTurnId: 'turn-1',
        input: [{ type: 'text', text: 'now', text_elements: [] }],
      },
    ]);
    complete(h, 'turn-1');
    await flush();
    expect(h.app.callsOf('turn/start')).toHaveLength(1);
    ack();
    await steering;
    await flush();
    expect(h.app.callsOf('turn/start')[1]).toMatchObject({
      input: [{ text: 'later' }],
    });
    expect(h.proxy.attach().queued).toEqual([]);
  });

  it('recovers a missed goal turn boundary and steers the confirmed successor once', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('first');
    await h.proxy.send('progress?');
    await h.proxy.send('later');
    h.app.results.set('thread/turns/list', () => ({
      data: [
        { id: 'turn-2', status: 'inProgress' },
        { id: 'turn-1', status: 'inProgress' },
      ],
    }));
    h.app.results.set('turn/steer', (p) => {
      if ((p as { expectedTurnId: string }).expectedTurnId === 'turn-1')
        throw new Error('expected active turn id `turn-1` but found `turn-2`');
      return { turnId: 'turn-2' };
    });
    await h.proxy.steerQueued(0, h.proxy.attach().steerToken!);
    expect(h.app.callsOf('turn/steer')).toMatchObject([
      { expectedTurnId: 'turn-1', input: [{ text: 'progress?' }] },
      { expectedTurnId: 'turn-2', input: [{ text: 'progress?' }] },
    ]);
    expect(h.proxy.attach().queued).toEqual(['later']);
    expect(h.proxy.codexTurnId(2)).toBe('turn-2');
    // An old start must not roll back the target for the next queued send.
    h.app.note('turn/started', {
      threadId: THREAD,
      turn: { id: 'turn-1', status: 'inProgress' },
    });
    expect(h.proxy.attach().steerToken).toMatch(/^turn-2\//);
    complete(h, 'turn-2');
    await flush();
    expect(h.app.callsOf('turn/start')[1]).toMatchObject({
      input: [{ text: 'later' }],
    });
  });

  it.each(['moved', 'completed', 'unavailable', 'twice', 'timeout'])(
    'protects the queue when steer recovery is unsafe (%s)',
    async (mode) => {
      const h = harness();
      await h.proxy.start();
      await h.proxy.send('first');
      await h.proxy.send('queued');
      h.app.results.set('thread/turns/list', () => {
        if (mode === 'unavailable') throw new Error('offline');
        return {
          data: [
            {
              id: mode === 'moved' ? 'turn-3' : 'turn-2',
              status: mode === 'completed' ? 'completed' : 'inProgress',
            },
            { id: 'turn-1', status: 'completed' },
          ],
        };
      });
      h.app.results.set('turn/steer', () => {
        if (mode === 'timeout') throw new Error('timeout');
        throw new Error('expected active turn id `turn-1` but found `turn-2`');
      });
      await expect(
        h.proxy.steerQueued(0, h.proxy.attach().steerToken!),
      ).rejects.toThrow(mode === 'timeout' ? /timeout/ : /active turn changed/);
      expect(h.app.callsOf('turn/steer')).toHaveLength(
        mode === 'twice' ? 2 : 1,
      );
      expect(h.proxy.attach().queued).toEqual(['queued']);
    },
  );

  it('does not retry a rejected steer after Stop', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('first');
    await h.proxy.send('later');
    h.app.results.set('turn/steer', () => {
      throw new Error('expected active turn id `turn-1` but found `turn-2`');
    });
    const steering = h.proxy.steerQueued(0, h.proxy.attach().steerToken!);
    const stopped = h.proxy.interrupt();
    await expect(steering).rejects.toThrow(/active turn changed/);
    expect(await stopped).toEqual(['later']);
    expect(h.app.callsOf('turn/steer')).toHaveLength(1);
  });

  it('returns only unsent messages when Stop races a steer', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('first');
    await h.proxy.send('now');
    await h.proxy.send('later');
    h.app.results.set('turn/steer', () => ({ turnId: 'turn-1' }));
    const steering = h.proxy.steerQueued(0, h.proxy.attach().steerToken!);
    const stopped = h.proxy.interrupt();
    await steering;
    expect(await stopped).toEqual(['later']);
    expect(h.proxy.attach().queued).toEqual([]);
  });

  it('keeps rejected steers queued and never steers a slash action', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('first');
    await h.proxy.send('/review');
    await h.proxy.send('other');
    const token = h.proxy.attach().steerToken!;
    await expect(h.proxy.steerQueued(0, token)).rejects.toThrow(/own turn/);
    h.app.results.set('turn/steer', () => {
      throw new Error('not steerable');
    });
    await expect(h.proxy.steerQueued(1, token)).rejects.toThrow(
      /not steerable/,
    );
    expect(h.proxy.attach().queued).toEqual(['/review', 'other']);
    expect(await h.proxy.interrupt()).toEqual(['/review', 'other']);
  });

  it('recovers the desktop queue by thread id without sending on attach', async () => {
    let disk: string[] = [];
    const store = {
      write(id: string, pending: readonly string[]) {
        expect(id).toBe(THREAD);
        disk = [...pending];
      },
      read(id: string) {
        expect(id).toBe(THREAD);
        return [...disk];
      },
    };
    const first = harness();
    first.deps.queueStore = store;
    await first.proxy.start();
    await first.proxy.send('running');
    await first.proxy.send('later');
    await first.proxy.send('later');
    expect(disk).toEqual(['later', 'later']);
    const next = harness({ resume: true });
    next.deps.queueStore = store;
    await next.proxy.start();
    expect(next.proxy.attach().queued).toEqual(['later', 'later']);
    expect(next.app.callsOf('turn/start')).toHaveLength(0);
    await next.proxy.send('last');
    await flush();
    expect(next.app.callsOf('turn/start')).toHaveLength(1);
    expect(disk).toEqual(['later', 'last']);
    expect(await next.proxy.interrupt()).toEqual(['later', 'last']);
    expect(disk).toEqual([]);
  });

  it('queues messages during a turn and sends each after the one before ends', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('one');
    expect(await h.proxy.send('two')).toEqual({ queued: true });
    expect(await h.proxy.send('three')).toEqual({ queued: true });
    expect(h.proxy.attach().queued).toEqual(['two', 'three']);
    runTurn(h, 'turn-1');
    complete(h, 'turn-1');
    await flush();
    expect(h.app.callsOf('turn/start')).toHaveLength(2);
    expect(h.proxy.attach().queued).toEqual(['three']);
    expect(h.log).toEqual([
      `snap:${THREAD}:1`,
      `end:${THREAD}:1`,
      `snap:${THREAD}:2`,
    ]);
    expect(h.proxy.codexTurnId(2)).toBe('turn-2');
    runTurn(h, 'turn-2');
    complete(h, 'turn-2');
    await flush();
    expect(h.app.callsOf('turn/start')).toHaveLength(3);
    expect(h.proxy.attach().queued).toEqual([]);
  });

  it('marks a turn sent without a snapshot as not undoable', async () => {
    const h = harness({ snapshot: () => Promise.resolve(false) });
    await h.proxy.start();
    await h.proxy.send('x');
    runTurn(h, 'turn-1');
    h.app.note('item/completed', {
      threadId: THREAD,
      turnId: 'turn-1',
      item: {
        type: 'fileChange',
        id: 'fc',
        status: 'completed',
        changes: [{ path: 'a.ts', kind: { type: 'update' } }],
      },
    });
    complete(h, 'turn-1');
    await flush();
    expect(items(h).at(-1)).toEqual({
      kind: 'turnEnd',
      id: 'turnEnd-1',
      turn: 1,
      paths: ['/repo/a.ts'],
      undoable: false,
    });
    expect(h.log).not.toContain(`end:${THREAD}:1`);
  });

  it('numbers a turn Codex starts by itself and snapshots it', async () => {
    const h = harness();
    await h.proxy.start();
    runTurn(h, 'self-1');
    await flush();
    expect(h.proxy.status().state).toBe('running');
    expect(h.proxy.codexTurnId(1)).toBe('self-1');
    complete(h, 'self-1');
    await flush();
    expect(h.log).toEqual([`snap:${THREAD}:1`, `end:${THREAD}:1`]);
    expect(h.proxy.status().state).toBe('idle');
  });

  it('gives the turn number back when turn/start fails', async () => {
    const h = harness();
    await h.proxy.start();
    h.app.results.set('turn/start', () => {
      throw new Error('boom');
    });
    await expect(h.proxy.send('x')).rejects.toThrow('boom');
    expect(h.proxy.attach().turn).toBe(0);
    expect(h.proxy.status().state).toBe('idle');
  });

  it.each([
    ['branch main', { type: 'baseBranch', branch: 'main' }],
    ['commit abc123', { type: 'commit', sha: 'abc123', title: null }],
    [
      'custom check the docs',
      { type: 'custom', instructions: 'check the docs' },
    ],
  ])('reviews %s', async (arg, target) => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('/review ' + arg);
    expect(h.app.callsOf('review/start')).toEqual([
      { threadId: THREAD, target },
    ]);
  });
  it('runs /compact and /review as turns', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('/compact');
    expect(h.app.callsOf('thread/compact/start')).toEqual([
      { threadId: THREAD },
    ]);
    expect(h.app.callsOf('turn/start')).toEqual([]);
    // compact's reply has no turn: the id comes with turn/started.
    h.app.note('turn/started', {
      threadId: THREAD,
      turn: { id: 'compact-1', status: 'inProgress' },
    });
    await flush();
    expect(h.proxy.codexTurnId(1)).toBe('compact-1');
    complete(h, 'compact-1');
    await flush();
    await h.proxy.send('/review');
    expect(h.app.callsOf('review/start')).toEqual([
      { threadId: THREAD, target: { type: 'uncommittedChanges' } },
    ]);
    expect(h.proxy.codexTurnId(2)).toBe('turn-review');
  });
});

describe('CodexSessionProxy approvals and questions', () => {
  async function running(): Promise<H> {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('go');
    runTurn(h, 'turn-1');
    return h;
  }
  const cmd = {
    threadId: THREAD,
    turnId: 'turn-1',
    itemId: 'c1',
    command: "/bin/zsh -lc 'rm -rf build'",
    cwd: CWD,
    reason: 'clean up',
  };

  it('routes desktop viewer requests through normal command approval', async () => {
    const h = await running();
    const answer = h.app.ask(
      'item/commandExecution/requestApproval',
      { ...cmd, command: "/bin/zsh -lc 'open demo.html'" },
      7,
    );
    await flush();
    expect(h.proxy.attach().pending).toMatchObject([
      { id: 'codex-7', toolName: 'Bash', input: { command: 'open demo.html' } },
    ]);
    h.proxy.answer('codex-7', { behavior: 'allow' });
    expect(await answer).toEqual({ decision: 'accept' });
  });

  it.each([
    [{ behavior: 'allow' } as const, 'accept'],
    [{ behavior: 'allow', always: true } as const, 'acceptForSession'],
    [{ behavior: 'deny', message: 'no' } as const, 'decline'],
  ])('answers a command approval %o with %s', async (dec, want) => {
    const h = await running();
    const answer = h.app.ask('item/commandExecution/requestApproval', cmd, 7);
    await flush();
    const [card] = h.proxy.attach().pending;
    expect(card).toMatchObject({
      id: 'codex-7',
      toolName: 'Bash',
      input: { command: 'rm -rf build', cwd: CWD, description: 'clean up' },
      canAlwaysAllow: true,
    });
    expect(h.proxy.status().state).toBe('needs_you');
    expect(h.proxy.presence(h.now()).needsYouSince).toBe(h.now());
    expect(h.proxy.answer('codex-7', dec)).toEqual({ ok: true });
    expect(await answer).toEqual({ decision: want });
    expect(h.proxy.attach().pending).toEqual([]);
    expect(h.proxy.status().state).toBe('running');
    expect(h.proxy.answer('codex-7', dec)).toEqual({ ok: false });
  });

  it('shows a file approval with the paths of its fileChange item', async () => {
    const h = await running();
    h.app.note('item/started', {
      threadId: THREAD,
      turnId: 'turn-1',
      item: {
        type: 'fileChange',
        id: 'fc1',
        status: 'inProgress',
        changes: [{ path: 'src/a.ts', kind: { type: 'update' } }],
      },
    });
    const answer = h.app.ask(
      'item/fileChange/requestApproval',
      { threadId: THREAD, turnId: 'turn-1', itemId: 'fc1' },
      8,
    );
    await flush();
    expect(h.proxy.attach().pending[0]).toMatchObject({
      toolName: 'Edit',
      input: { file_path: '/repo/src/a.ts', paths: ['/repo/src/a.ts'] },
    });
    h.proxy.answer('codex-8', { behavior: 'allow' });
    expect(await answer).toEqual({ decision: 'accept' });
  });

  it('answers legacy approvals approved / denied', async () => {
    const h = await running();
    const a = h.app.ask(
      'execCommandApproval',
      {
        conversationId: THREAD,
        callId: 'c',
        command: ['ls', '-la'],
        cwd: CWD,
      },
      'L1',
    );
    await flush();
    expect(h.proxy.attach().pending[0]?.input.command).toBe('ls -la');
    h.proxy.answer('codex-L1', { behavior: 'allow' });
    expect(await a).toEqual({ decision: 'approved' });
    const b = h.app.ask(
      'applyPatchApproval',
      {
        conversationId: THREAD,
        callId: 'p',
        fileChanges: { '/repo/a.ts': { type: 'update' } },
      },
      'L2',
    );
    await flush();
    h.proxy.answer('codex-L2', { behavior: 'deny', message: 'nope' });
    expect(await b).toEqual({ decision: { denied: { rejection: 'nope' } } });
  });

  it('maps question answers back by question id and never echoes a secret', async () => {
    const h = await running();
    const answer = h.app.ask(
      'item/tool/requestUserInput',
      {
        threadId: THREAD,
        turnId: 'turn-1',
        itemId: 'q',
        questions: [
          {
            id: 'color',
            header: 'Color',
            question: 'Which color?',
            options: [
              { label: 'Red', description: 'warm' },
              { label: 'Blue', description: '' },
            ],
          },
          {
            id: 'token',
            header: 'Token',
            question: 'API token?',
            isSecret: true,
          },
        ],
      },
      9,
    );
    await flush();
    const card = h.proxy.attach().pending[0];
    expect(card?.toolName).toBe('AskUserQuestion');
    expect(card?.input).toEqual({
      questions: [
        {
          question: 'Which color?',
          header: 'Color',
          options: [{ label: 'Red', description: 'warm' }, { label: 'Blue' }],
          multiSelect: false,
        },
        {
          question: 'API token?',
          header: 'Token',
          options: [],
          multiSelect: false,
          secret: true,
        },
      ],
    });
    // Half answered: the card stays.
    expect(
      h.proxy.answer('codex-9', {
        behavior: 'allow',
        answers: { 'Which color?': 'Red' },
      }),
    ).toEqual({ ok: false });
    expect(
      h.proxy.answer('codex-9', {
        behavior: 'allow',
        answers: { 'Which color?': 'Red', 'API token?': 'sk-SECRET' },
      }),
    ).toEqual({ ok: true });
    expect(await answer).toEqual({
      answers: {
        color: { answers: ['Red'] },
        token: { answers: ['sk-SECRET'] },
      },
    });
    expect(JSON.stringify(h.events)).not.toContain('sk-SECRET');
    expect(JSON.stringify(h.proxy.attach())).not.toContain('sk-SECRET');
  });

  it('skipping questions sends no answers', async () => {
    const h = await running();
    const answer = h.app.ask(
      'item/tool/requestUserInput',
      {
        threadId: THREAD,
        turnId: 'turn-1',
        itemId: 'q',
        questions: [{ id: 'a', question: 'A?', options: null }],
      },
      10,
    );
    await flush();
    h.proxy.answer('codex-10', { behavior: 'deny', message: 'skip' });
    expect(await answer).toEqual({ answers: {} });
  });

  it('removes a card resolved elsewhere', async () => {
    const h = await running();
    const answer = h.app.ask('item/commandExecution/requestApproval', cmd, 11);
    await flush();
    expect(h.proxy.attach().pending).toHaveLength(1);
    h.app.note('serverRequest/resolved', { threadId: THREAD, requestId: 11 });
    expect(h.proxy.attach().pending).toEqual([]);
    expect(await answer).toEqual({ decision: 'cancel' });
    expect(h.proxy.status().state).toBe('running');
  });

  it('elicitations: no fields asks, fields return typed answers', async () => {
    const h = await running();
    const asked = h.app.ask(
      'mcpServer/elicitation/request',
      {
        threadId: THREAD,
        turnId: 'turn-1',
        serverName: 'github',
        mode: 'form',
        message: 'Allow access?',
        requestedSchema: { type: 'object', properties: {} },
      },
      12,
    );
    await flush();
    expect(h.proxy.attach().pending[0]).toMatchObject({
      toolName: 'mcp__github',
      input: { description: 'Allow access?' },
    });
    h.proxy.answer('codex-12', { behavior: 'allow' });
    expect(await asked).toEqual({ action: 'accept', content: {}, _meta: null });
    const form = h.app.ask(
      'mcpServer/elicitation/request',
      {
        threadId: THREAD,
        turnId: 'turn-1',
        serverName: 'jira',
        mode: 'form',
        message: 'Project?',
        requestedSchema: {
          type: 'object',
          properties: { key: { type: 'string' } },
        },
      },
      13,
    );
    await flush();
    h.proxy.answer('codex-13', { behavior: 'allow', answers: { key: 'ABC' } });
    expect(await form).toEqual({
      action: 'accept',
      content: { key: 'ABC' },
      _meta: null,
    });
  });

  it('grants asked permissions for the turn or the session', async () => {
    const h = await running();
    const p = {
      threadId: THREAD,
      turnId: 'turn-1',
      itemId: 'p',
      reason: 'needs network',
      permissions: { network: { enabled: true } },
    };
    const a = h.app.ask('item/permissions/requestApproval', p, 14);
    await flush();
    h.proxy.answer('codex-14', { behavior: 'allow', always: true });
    expect(await a).toEqual({
      permissions: { network: { enabled: true } },
      scope: 'session',
    });
    const b = h.app.ask('item/permissions/requestApproval', p, 15);
    await flush();
    h.proxy.answer('codex-15', { behavior: 'deny', message: 'no' });
    expect(await b).toEqual({ permissions: {}, scope: 'turn' });
  });

  it('shows 0.179 entries on the card and echoes the request back as received', async () => {
    const h = await running();
    const fileSystem = {
      read: null,
      write: ['/w/legacy'],
      globScanMaxDepth: 4,
      entries: [
        { path: { type: 'path', path: '/w/out' }, access: 'write' },
        {
          path: { type: 'glob_pattern', pattern: '/w/**/*.md' },
          access: 'read',
        },
        {
          path: {
            type: 'special',
            value: { kind: 'project_roots', subpath: 'docs' },
          },
          access: 'read',
        },
        {
          path: { type: 'special', value: { kind: 'tmpdir' } },
          access: 'write',
        },
        { path: { type: 'path', path: '/w/.env' }, access: 'deny' },
        { path: { type: 'future_kind', x: 1 }, access: 'read' },
      ],
      somethingNew: { keep: true },
    };
    const p = {
      threadId: THREAD,
      turnId: 'turn-1',
      itemId: 'p',
      environmentId: null,
      startedAtMs: 1,
      cwd: '/w',
      reason: 'write the docs',
      permissions: { network: null, fileSystem },
    };
    const a = h.app.ask('item/permissions/requestApproval', p, 16);
    await flush();
    const card = h.proxy.attach().pending[0];
    expect(card?.input).toMatchObject({
      write: ['/w/legacy', '/w/out', '<tmpdir>'],
      read: ['/w/**/*.md', '<project roots>/docs'],
      deny: ['/w/.env'],
    });
    expect(card?.input['other']).toEqual([
      JSON.stringify(fileSystem.entries[5]),
    ]);
    h.proxy.answer('codex-16', { behavior: 'allow' });
    expect(await a).toEqual({ permissions: { fileSystem }, scope: 'turn' });
  });
});

describe('CodexSessionProxy interrupt, choice, models, fork', () => {
  it('interrupts the running turn, cancels cards and hands back the queue', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('one');
    await h.proxy.send('two');
    runTurn(h, 'turn-1');
    const card = h.app.ask(
      'item/commandExecution/requestApproval',
      { threadId: THREAD, turnId: 'turn-1', itemId: 'c', command: 'ls' },
      20,
    );
    await flush();
    expect(await h.proxy.interrupt()).toEqual(['two']);
    expect(await card).toEqual({ decision: 'cancel' });
    expect(h.app.callsOf('turn/interrupt')).toEqual([
      { threadId: THREAD, turnId: 'turn-1' },
    ]);
    complete(h, 'turn-1', 'interrupted');
    await flush();
    expect(h.proxy.status().state).toBe('idle');
    expect(h.app.callsOf('turn/start')).toHaveLength(1);
  });

  it('maps model/list and applies the pick on the next turn/start', async () => {
    const h = harness();
    await h.proxy.start();
    const models = await h.proxy.models();
    expect(models).toEqual([
      {
        value: 'gpt-5.5-codex',
        displayName: 'GPT-5.5 Codex',
        description: 'Default',
        effortLevels: ['minimal', 'low', 'high'],
      },
      { value: 'gpt-mini', displayName: 'Mini', effortLevels: ['low'] },
    ]);
    const r = await h.proxy.setChoice({
      model: 'gpt-mini',
      effort: 'high',
      ultracode: true,
    });
    // high is not offered by Mini; ultracode is Claude-only.
    expect(r).toEqual({ choice: { model: 'gpt-mini' } });
    expect(h.saved).toEqual([{ id: THREAD, c: { model: 'gpt-mini' } }]);
    await h.proxy.setChoice({ model: 'gpt-mini', effort: 'low' });
    expect(metas(h).at(-1)).toMatchObject({
      model: 'gpt-mini',
      choice: { model: 'gpt-mini', effort: 'low' },
    });
    await h.proxy.send('x');
    expect(h.app.callsOf('turn/start')[0]).toMatchObject({
      model: 'gpt-mini',
      effort: 'low',
    });
    expect(h.app.callsOf('model/list')).toHaveLength(1);
  });

  it('starts with the stored pick', async () => {
    const h = harness({ choice: { model: 'gpt-mini', effort: 'low' } });
    await h.proxy.start();
    expect(h.proxy.attach().model).toBe('gpt-mini');
    await h.proxy.send('x');
    expect(h.app.callsOf('turn/start')[0]).toMatchObject({
      model: 'gpt-mini',
      effort: 'low',
    });
  });

  it('forks through the Codex turn id of our turn', async () => {
    const h = harness({
      resume: true,
      turns: [
        { id: 'h1', status: 'completed', items: [] },
        { id: 'h2', status: 'completed', items: [] },
      ],
    });
    await h.proxy.start();
    expect(await h.proxy.fork(1)).toEqual({ sessionId: 'thr-fork' });
    expect(h.app.callsOf('thread/fork')).toEqual([
      { threadId: THREAD, lastTurnId: 'h1', excludeTurns: true },
    ]);
    await expect(h.proxy.fork(5)).rejects.toThrow(/not part/);
  });

  it('undo goes to the thread id and refuses during a turn', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.undoTurn(1);
    expect(h.log).toContain(`restore:${THREAD}:1`);
    await h.proxy.send('x');
    await expect(h.proxy.undoTurn(1)).rejects.toThrow(/in progress/);
  });

  it.each([
    ['completed', 'done'],
    ['failed', 'failed'],
    ['interrupted', 'stopped'],
    ['inProgress', 'running'],
    ['newer', 'running'],
  ])('checks idle parent against child status %s', async (status, expected) => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('x');
    runTurn(h, 'turn-1');
    h.app.note('item/completed', {
      threadId: THREAD,
      turnId: 'turn-1',
      item: {
        type: 'collabAgentToolCall',
        id: 'spawn',
        tool: 'spawnAgent',
        status: 'completed',
        receiverThreadIds: ['sub-1'],
        prompt: 'Look around',
        agentsStates: { 'sub-1': { status: 'running' } },
      },
    });

    h.app.results.set('thread/turns/list', () => ({
      data: [
        { id: 'child-turn', status: status === 'newer' ? 'completed' : status },
      ],
    }));
    complete(h, 'turn-1');
    if (status === 'newer')
      h.app.note('turn/started', {
        threadId: 'sub-1',
        turn: { id: 'next', status: 'inProgress' },
      });
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.app.callsOf('thread/turns/list')).toContainEqual(
      expect.objectContaining({
        threadId: 'sub-1',
        limit: 1,
        itemsView: 'notLoaded',
      }),
    );
    expect(h.proxy.status().agentRows).toMatchObject([{ status: expected }]);
    expect(h.proxy.status().agents).toBe(
      expected === 'running' ? 1 : undefined,
    );
  });

  it('stops a sub-agent by interrupting its thread turn', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('x');
    runTurn(h, 'turn-1');
    h.app.note('item/completed', {
      threadId: THREAD,
      turnId: 'turn-1',
      item: {
        type: 'collabAgentToolCall',
        id: 'spawn',
        tool: 'spawnAgent',
        status: 'completed',
        receiverThreadIds: ['sub-1'],
        prompt: 'Look around',
        agentsStates: { 'sub-1': { status: 'running' } },
      },
    });
    const cardId = 'spawn:sub-1';
    expect(await h.proxy.stopSubagent(cardId)).toEqual({ ok: false });
    h.app.note('turn/started', {
      threadId: 'sub-1',
      turn: { id: 'sub-turn', status: 'inProgress' },
    });
    h.app.note('item/completed', {
      threadId: 'sub-1',
      turnId: 'sub-turn',
      item: { type: 'agentMessage', id: 'sa', text: 'looking' },
    });
    expect(h.proxy.subagent(cardId).items).toHaveLength(1);
    expect(h.proxy.attach().turn).toBe(1); // a sub-agent's turn is not ours
    expect(await h.proxy.stopSubagent(cardId)).toEqual({ ok: true });
    expect(h.app.callsOf('turn/interrupt')).toEqual([
      { threadId: 'sub-1', turnId: 'sub-turn' },
    ]);
    expect(h.proxy.status().agents).toBe(1);
    const end = (id: string) =>
      h.app.note('turn/completed', {
        threadId: 'sub-1',
        turn: { id, status: 'interrupted' },
      });
    end('old-turn');
    expect(h.proxy.status().agents).toBe(1);
    end('sub-turn');
    expect(h.proxy.status().agents).toBeUndefined();
    expect(h.proxy.status().agentRows).toMatchObject([{ status: 'stopped' }]);
    expect(h.proxy.attach().items.find((i) => i.id === cardId)).toMatchObject({
      status: 'stopped',
    });
  });
});

describe('CodexSessionProxy exit', () => {
  it('goes to error with the stderr tail when the app-server dies, then exits', async () => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('x');
    const card = h.app.ask(
      'item/commandExecution/requestApproval',
      { threadId: THREAD, turnId: 'turn-1', itemId: 'c', command: 'ls' },
      30,
    );
    await flush();
    h.app.die(1, 'noise\nERROR: auth expired\n');
    expect(await card).toEqual({ decision: 'cancel' });
    const s = h.proxy.attach();
    expect(s.state).toBe('error');
    expect(s.error).toMatch(/exit code 1/);
    expect(s.error).toMatch(/auth expired/);
    await expect(h.proxy.send('y')).rejects.toThrow(/error state/);
    expect(h.proxy.shouldExit(h.now())).toBe(false);
    expect(h.proxy.shouldExit(h.now() + ERROR_EXIT_MS)).toBe(true);
  });

  it('stops after the idle time with nothing running, not while a turn runs', async () => {
    const h = harness();
    await h.proxy.start();
    expect(h.proxy.shouldExit(h.now() + IDLE_STOP_MS - 1)).toBe(false);
    expect(h.proxy.shouldExit(h.now() + IDLE_STOP_MS)).toBe(true);
    await h.proxy.send('x');
    expect(h.proxy.shouldExit(h.now() + IDLE_STOP_MS * 2)).toBe(false);
    // A ping is activity.
    complete(h, 'turn-1');
    await flush();
    h.advance(IDLE_STOP_MS - 10);
    h.proxy.ping({ viewerId: 'v', visible: true });
    expect(h.proxy.shouldExit(h.now() + 100)).toBe(false);
    expect(h.proxy.presence(h.now()).lookingNow).toBe(true);
  });
});

describe('Codex settings', () => {
  it('only toggles personal servers and keeps credentials out of the result', async () => {
    const h = harness();
    await h.proxy.start();
    let enabled = true;
    h.app.results.set('config/read', () => {
      const personal = { notes: { enabled, env: { KEY: 'secret' } } };
      const project = { tools: { command: 'project-tool' } };
      return {
        config: { mcp_servers: { ...personal, ...project } },
        layers: [
          {
            name: { type: 'user' },
            version: 'v1',
            config: { mcp_servers: personal },
          },
          {
            name: { type: 'project' },
            version: 'v2',
            config: { mcp_servers: project },
          },
        ],
      };
    });
    h.app.results.set('config/value/write', () => {
      enabled = false;
      return { status: 'ok' };
    });
    await expect(
      h.proxy.agentSettings({
        section: 'mcp',
        change: { id: 'tools', enabled: false },
      }),
    ).rejects.toThrow('Invalid server');
    expect(
      await h.proxy.agentSettings({
        section: 'mcp',
        change: { id: 'notes', enabled: false },
      }),
    ).toEqual([
      { name: 'notes', detail: 'Personal', enabled: false },
      { name: 'tools', detail: 'Managed in configuration' },
    ]);
    expect(h.app.callsOf('config/value/write')).toEqual([
      {
        keyPath: 'mcp_servers.notes.enabled',
        value: false,
        mergeStrategy: 'replace',
        expectedVersion: 'v1',
      },
    ]);
  });
  it('allows changes only to discovered skills by path', async () => {
    const h = harness();
    await h.proxy.start();
    const path = '/skills/foo/SKILL.md';
    h.app.results.set('skills/list', () => ({
      data: [{ skills: [{ name: 'foo', scope: 'user', path, enabled: true }] }],
    }));
    h.app.results.set('skills/config/write', () => ({
      effectiveEnabled: false,
    }));
    await expect(
      h.proxy.agentSettings({
        section: 'skills',
        change: { id: '/unknown', enabled: false },
      }),
    ).rejects.toThrow('Skill');
    expect(
      await h.proxy.agentSettings({
        section: 'skills',
        change: { id: path, enabled: false },
      }),
    ).toEqual([{ name: 'foo', detail: 'user', path, enabled: false }]);
    expect(h.app.callsOf('skills/config/write')).toEqual([
      { path, enabled: false },
    ]);
  });
});

describe('Codex desktop extensions', () => {
  it('keeps executable paths local and requires a separate decision per registered tool call', async () => {
    const h = harness({
      dynamicTools: () =>
        Promise.resolve([
          {
            name: 'echo',
            description: 'Echo',
            inputSchema: { type: 'object' },
            executable: '/bin/cat',
          },
        ]),
    });
    await h.proxy.start();
    expect(JSON.stringify(h.app.callsOf('thread/start'))).not.toContain(
      '/bin/cat',
    );
    const req = {
      threadId: THREAD,
      tool: 'echo',
      arguments: { text: 'abc', apiKey: 'private-value' },
    };
    expect(
      await h.app.ask('item/tool/call', { ...req, tool: 'unknown' }, 19),
    ).toMatchObject({ success: false });
    const pending = h.app.ask('item/tool/call', req, 20);
    expect(JSON.stringify(h.proxy.attach().pending)).not.toContain(
      'private-value',
    );
    expect(
      h.proxy.answer('codex-20', { behavior: 'allow', always: true }),
    ).toEqual({ ok: false });
    expect(
      h.proxy.answer('codex-20', { behavior: 'deny', message: 'no' }),
    ).toEqual({ ok: true });
    expect(await pending).toMatchObject({ success: false });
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
  complete(h, 'turn-1');
  await finish;
  expect(h.proxy.attach().queued).toEqual(['queued']);
});

it('interrupts a compaction stopped before turn/started names the turn', async () => {
  const h = harness();
  await h.proxy.start();
  await h.proxy.send('/compact');
  await h.proxy.interrupt();
  runTurn(h, 'compact-stop');
  await flush();
  expect(h.app.callsOf('turn/interrupt')).toEqual([
    { threadId: THREAD, turnId: 'compact-stop' },
  ]);
  complete(h, 'compact-stop', 'interrupted');
  await flush();
  expect(h.proxy.status().state).toBe('idle');
});
it.each([
  ['turn-1', 'interrupted', 'idle'],
  ['turn-1', 'inProgress', 'running'],
  ['different', 'interrupted', 'running'],
])('checks interrupt history for %s %s', async (id, status, expected) => {
  const h = harness();
  await h.proxy.start();
  await h.proxy.send('test');
  runTurn(h, 'turn-1');
  h.app.results.set('thread/turns/list', () => ({
    data: [{ id, status, items: [] }],
  }));
  vi.useFakeTimers();
  try {
    await h.proxy.interrupt();
    await vi.advanceTimersByTimeAsync(1600);
    expect(h.proxy.status().state).toBe(expected);
  } finally {
    vi.useRealTimers();
  }
});

it('returns queued drafts even if Codex rejects the interrupt', async () => {
  const h = harness();
  await h.proxy.start();
  await h.proxy.send('one');
  await h.proxy.send('unsent');
  runTurn(h, 'turn-1');
  h.app.results.set('turn/interrupt', () => {
    throw new Error('timeout');
  });
  expect(await h.proxy.interrupt()).toEqual(['unsent']);
  expect(h.proxy.status().state).toBe('running');
  await expect(h.proxy.interrupt()).rejects.toThrow('timeout');
});

it.each(['interrupt', 'external', 'shutdown'])(
  'cancels Codex permission requests on %s, including late requests',
  async (mode) => {
    const h = harness();
    await h.proxy.start();
    await h.proxy.send('first');
    runTurn(h, 'turn-1');
    const ask = (id: number, turnId = 'turn-1') =>
      h.app.ask(
        'item/permissions/requestApproval',
        {
          threadId: THREAD,
          turnId,
          itemId: 'p',
          permissions: { network: { enabled: true } },
        },
        id,
      );
    const pending = ask(81);
    await flush();
    expect(h.proxy.attach().pending).toHaveLength(1);
    if (mode === 'shutdown') await h.proxy.close();
    else if (mode === 'external') complete(h, 'turn-1', 'interrupted');
    else await h.proxy.interrupt();
    const denied = { permissions: {}, scope: 'turn' };
    expect(h.proxy.attach().pending).toEqual([]);
    expect(await pending).toEqual(denied);
    expect(
      h.proxy.answer('codex-81', { behavior: 'allow', always: true }),
    ).toEqual({ ok: false });
    expect(await ask(82)).toEqual(denied);
    expect(h.proxy.status().pending).toBe(0);
    if (mode === 'shutdown') return;
    if (mode === 'interrupt') complete(h, 'turn-1', 'interrupted');
    await flush();
    await h.proxy.send('second');
    runTurn(h, 'turn-2');
    const next = ask(83, 'turn-2');
    await flush();
    expect(h.proxy.attach().pending).toHaveLength(1);
    h.proxy.answer('codex-83', { behavior: 'deny', message: 'no' });
    expect(await next).toEqual(denied);
  },
);

it('edits a running Codex goal in place and ignores another thread clearing it', async () => {
  const h = harness();
  h.app.results.set('thread/goal/set', () => ({
    goal: { objective: 'Revised', status: 'active', tokensUsed: 10 },
  }));
  await h.proxy.start();
  await h.proxy.send('Start');
  expect(await h.proxy.send('/goal Revised')).toEqual({ queued: false });
  expect(h.app.callsOf('thread/inject_items')).toEqual([
    {
      threadId: THREAD,
      items: [
        {
          type: 'message',
          role: 'user',
          content: [
            {
              type: 'input_text',
              text: expect.stringContaining('/goal Revised'),
            },
          ],
        },
      ],
    },
  ]);
  expect(h.app.callsOf('turn/start')).toHaveLength(1);
  expect(h.app.callsOf('thread/goal/set')).toEqual([
    {
      threadId: THREAD,
      origin: 'user',
      objective: 'Revised',
      status: 'active',
    },
  ]);
  h.app.note('thread/goal/cleared', { threadId: 'other' });
  expect(h.proxy.attach().goal).toBe('Revised');
  h.app.note('thread/goal/cleared', { threadId: THREAD });
  expect(h.proxy.attach().goal).toBeUndefined();
});

it('restores a Codex goal on resume and removes it on completion', async () => {
  const h = harness({ resume: true });
  const goal = { objective: 'Finish docs', status: 'active', tokensUsed: 54 };
  h.app.results.set('thread/goal/get', () => ({ goal }));
  await h.proxy.start();
  await flush();
  expect(h.proxy.attach().goal).toBe(goal.objective);
  h.app.note('thread/goal/updated', {
    threadId: THREAD,
    goal: { ...goal, status: 'complete' },
  });
  expect(h.proxy.attach().goal).toBeUndefined();
});

it('records explicit resume before automatic continuation and keeps a later pause last', async () => {
  const h = harness();
  await h.proxy.start();
  h.app.results.set('thread/goal/set', (p) => ({
    goal: {
      objective: 'Port',
      status: (p as { status: string }).status,
      tokensUsed: 0,
    },
  }));
  h.app.results.set('thread/goal/get', () => ({ goal: null }));
  h.app.results.set('thread/goal/clear', () => ({}));
  const start = h.app.calls.length;
  await Promise.all([
    h.proxy.send('/goal resume'),
    h.proxy.send('/goal pause'),
  ]);
  expect(
    h.app.calls
      .slice(start)
      .filter(
        (c) =>
          c.method.startsWith('thread/goal/') ||
          c.method === 'thread/inject_items',
      ),
  ).toEqual([
    {
      method: 'thread/inject_items',
      params: {
        threadId: THREAD,
        items: [
          {
            type: 'message',
            role: 'user',
            content: [
              {
                type: 'input_text',
                text: expect.stringMatching(
                  /\/goal resume.*supersedes earlier/s,
                ),
              },
            ],
          },
        ],
      },
    },
    ...['active', 'paused'].map((status) => ({
      method: 'thread/goal/set',
      params: { origin: 'user', threadId: THREAD, status },
    })),
  ]);
  expect(h.proxy.attach().goal).toBeUndefined();
  await h.proxy.send('/goal');
  await h.proxy.send('/goal clear');
  expect(h.app.callsOf('thread/inject_items')).toHaveLength(1);
  expect(h.app.callsOf('turn/start')).toHaveLength(0);
});
it('does not activate without recording the resume or block a subsequent clear', async () => {
  const h = harness();
  await h.proxy.start();
  h.app.results.set('thread/inject_items', () => {
    throw new Error('history unavailable');
  });
  h.app.results.set('thread/goal/clear', () => ({}));
  await expect(h.proxy.send('/goal resume')).rejects.toThrow(
    'history unavailable',
  );
  expect(h.app.callsOf('thread/goal/set')).toHaveLength(0);
  await h.proxy.send('/goal clear');
  expect(h.app.callsOf('thread/goal/clear')).toHaveLength(1);
});
