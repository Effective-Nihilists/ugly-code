import { describe, expect, it } from 'vitest';
import {
  initialCodexState,
  itemsFromTurns,
  reduceCodexNotification,
  turnEndItem,
  turnPaths,
  type CodexState,
} from '../../../client/harness/codex/adapter';
import {
  parseNotification,
  TurnSchema,
  type CodexNotification,
} from '../../../client/harness/codex/protocol';
import type {
  ChatItem,
  ProxyEvent,
  SubagentItem,
} from '../../../shared/harness/types';

const CWD = '/repo';
const MAIN = 'thr-main';
const SUB = 'thr-sub';

function n(method: string, params: unknown): CodexNotification {
  const p = parseNotification(method, params);
  if (p === null) throw new Error(`fixture did not parse: ${method}`);
  return p;
}

function item(
  kind: 'item/started' | 'item/completed',
  it: Record<string, unknown>,
  threadId = MAIN,
): CodexNotification {
  return n(kind, { threadId, turnId: 't1', item: it });
}

interface Run {
  state: CodexState;
  events: ProxyEvent[];
}

function run(
  notes: CodexNotification[],
  state: CodexState = initialCodexState({ threadId: MAIN }),
  turn = 1,
): Run {
  let s = state;
  const events: ProxyEvent[] = [];
  let now = 1000;
  for (const note of notes) {
    const r = reduceCodexNotification(s, note, { turn, now, cwd: CWD });
    s = r.state;
    events.push(...r.events);
    now += 1000;
  }
  return { state: s, events };
}

function lastItems(events: ProxyEvent[]): Map<string, ChatItem> {
  const m = new Map<string, ChatItem>();
  for (const e of events)
    if (e.type === 'items') for (const it of e.items) m.set(it.id, it);
  return m;
}

function subItems(events: ProxyEvent[], card: string): Map<string, ChatItem> {
  const m = new Map<string, ChatItem>();
  for (const e of events)
    if (e.type === 'subItems' && e.toolUseId === card)
      for (const it of e.items) m.set(it.id, it);
  return m;
}

describe('codex adapter: items', () => {
  it('maps a userMessage to a user item with its text inputs joined', () => {
    const r = run([
      item('item/completed', {
        type: 'userMessage',
        id: 'u1',
        content: [
          { type: 'text', text: 'hello' },
          { type: 'image', url: 'x' },
          { type: 'text', text: 'world' },
        ],
      }),
    ]);
    expect(lastItems(r.events).get('u1')).toEqual({
      kind: 'user',
      id: 'u1',
      turn: 1,
      text: 'hello\nworld\nImage · Preview unavailable',
    });
  });

  it('streams agentMessage deltas and clears them on completion', () => {
    const r = run([
      item('item/started', { type: 'agentMessage', id: 'a1', text: '' }),
      n('item/agentMessage/delta', {
        threadId: MAIN,
        turnId: 't1',
        itemId: 'a1',
        delta: 'Hel',
      }),
      n('item/agentMessage/delta', {
        threadId: MAIN,
        turnId: 't1',
        itemId: 'a1',
        delta: 'lo.',
      }),
      item('item/completed', {
        type: 'agentMessage',
        id: 'a1',
        text: 'Hello.',
      }),
    ]);
    const streams = r.events
      .filter((e) => e.type === 'streaming')
      .map((e) => (e.type === 'streaming' ? e.text : ''));
    expect(streams).toEqual(['Hel', 'Hello.', '']);
    expect(lastItems(r.events).get('a1')).toEqual({
      kind: 'assistant',
      id: 'a1',
      turn: 1,
      text: 'Hello.',
    });
    expect(r.state.streaming).toBe('');
  });

  it('restarts the stream for a new agentMessage item', () => {
    const r = run([
      n('item/agentMessage/delta', {
        threadId: MAIN,
        turnId: 't1',
        itemId: 'a1',
        delta: 'one',
      }),
      n('item/agentMessage/delta', {
        threadId: MAIN,
        turnId: 't1',
        itemId: 'a2',
        delta: 'two',
      }),
    ]);
    const last = r.events.at(-1);
    expect(last).toEqual({ type: 'streaming', text: 'two' });
  });

  it('maps commandExecution to Bash with output and status', () => {
    const r = run([
      item('item/started', {
        type: 'commandExecution',
        id: 'c1',
        command: "/bin/zsh -lc 'ls -la'",
        cwd: '/repo',
        status: 'inProgress',
      }),
    ]);
    const started = lastItems(r.events).get('c1');
    expect(started).toMatchObject({
      kind: 'tool',
      name: 'Bash',
      input: { command: 'ls -la', cwd: '/repo' },
      status: 'running',
      paths: [],
    });
    const done = run(
      [
        item('item/completed', {
          type: 'commandExecution',
          id: 'c1',
          command: "/bin/zsh -lc 'ls -la'",
          cwd: '/repo',
          status: 'completed',
          aggregatedOutput: 'a\nb\n',
          exitCode: 0,
        }),
      ],
      r.state,
    );
    expect(lastItems(done.events).get('c1')).toMatchObject({
      status: 'done',
      resultText: 'a\nb\n',
    });
  });

  it('marks failed, declined and non-zero exit commands as errors and caps output', () => {
    const long = 'x'.repeat(5000) + 'END';
    const r = run([
      item('item/completed', {
        type: 'commandExecution',
        id: 'c1',
        command: 'false',
        status: 'failed',
      }),
      item('item/completed', {
        type: 'commandExecution',
        id: 'c2',
        command: 'rm -rf /',
        status: 'declined',
      }),
      item('item/completed', {
        type: 'commandExecution',
        id: 'c3',
        command: 'make',
        status: 'completed',
        exitCode: 2,
        aggregatedOutput: long,
      }),
    ]);
    const items = lastItems(r.events);
    expect(items.get('c1')).toMatchObject({ status: 'error' });
    expect(items.get('c2')).toMatchObject({ status: 'error' });
    const c3 = items.get('c3');
    expect(c3).toMatchObject({ status: 'error' });
    const text = c3?.kind === 'tool' ? (c3.resultText ?? '') : '';
    expect(text.length).toBeLessThanOrEqual(2000);
    expect(text.endsWith('END')).toBe(true);
  });

  it('maps fileChange to one Edit item with all paths absolute', () => {
    const r = run([
      item('item/completed', {
        type: 'fileChange',
        id: 'f1',
        status: 'completed',
        changes: [
          { path: 'src/a.ts', kind: { type: 'update', move_path: null } },
          { path: '/repo/b.ts', kind: { type: 'add' } },
          { path: 'old.ts', kind: { type: 'update', move_path: 'new.ts' } },
        ],
      }),
    ]);
    expect(lastItems(r.events).get('f1')).toEqual({
      kind: 'tool',
      id: 'f1',
      turn: 1,
      name: 'Edit',
      input: {
        file_path: '/repo/src/a.ts',
        changes: [
          { path: '/repo/src/a.ts', kind: 'update' },
          { path: '/repo/b.ts', kind: 'add' },
          { path: '/repo/old.ts', kind: 'update' },
        ],
      },
      status: 'done',
      paths: ['/repo/src/a.ts', '/repo/b.ts', '/repo/old.ts', '/repo/new.ts'],
    });
  });

  it('names a fileChange of only adds Write; a failed one is an error', () => {
    const r = run([
      item('item/completed', {
        type: 'fileChange',
        id: 'f1',
        status: 'failed',
        changes: [{ path: 'n.ts', kind: { type: 'add' } }],
      }),
    ]);
    expect(lastItems(r.events).get('f1')).toMatchObject({
      name: 'Write',
      status: 'error',
      input: { file_path: '/repo/n.ts' },
    });
  });

  it('maps mcpToolCall, webSearch and imageView', () => {
    const r = run([
      item('item/completed', {
        type: 'mcpToolCall',
        id: 'm1',
        server: 'docs',
        tool: 'search',
        status: 'completed',
        arguments: { q: 'zod' },
        result: { content: [{ type: 'text', text: 'found' }] },
      }),
      item('item/completed', {
        type: 'mcpToolCall',
        id: 'm2',
        server: 'docs',
        tool: 'fetch',
        status: 'failed',
        arguments: 'not-an-object',
        error: { message: 'boom' },
      }),
      item('item/completed', {
        type: 'webSearch',
        id: 'w1',
        query: 'codex app server',
      }),
      item('item/completed', {
        type: 'imageView',
        id: 'i1',
        path: 'shot.png',
      }),
    ]);
    const items = lastItems(r.events);
    expect(items.get('m1')).toMatchObject({
      name: 'mcp__docs__search',
      input: { q: 'zod' },
      status: 'done',
      resultText: 'found',
    });
    expect(items.get('m2')).toMatchObject({
      name: 'mcp__docs__fetch',
      input: {},
      status: 'error',
      resultText: 'boom',
    });
    expect(items.get('w1')).toMatchObject({
      name: 'WebSearch',
      input: { query: 'codex app server' },
      status: 'done',
    });
    expect(items.get('i1')).toMatchObject({
      name: 'Read',
      input: { file_path: '/repo/shot.png' },
      paths: [],
    });
  });

  it('shows plan and compaction as assistant notes; hides reasoning', () => {
    const r = run([
      item('item/completed', {
        type: 'reasoning',
        id: 'r1',
        summary: ['thinking'],
      }),
      item('item/completed', { type: 'plan', id: 'p1', text: '1. do it' }),
      item('item/completed', { type: 'contextCompaction', id: 'cc1' }),
    ]);
    const items = lastItems(r.events);
    expect(items.has('r1')).toBe(false);
    expect(items.get('p1')).toMatchObject({
      kind: 'assistant',
      text: '1. do it',
    });
    expect(items.get('cc1')).toMatchObject({
      kind: 'assistant',
      text: 'Context compacted.',
    });
  });

  it('ignores unknown item types and notifications safely', () => {
    const r = run([
      item('item/completed', { type: 'hookPrompt', id: 'h1' }),
      item('item/completed', { type: 'somethingNew' }),
      n('serverRequest/resolved', { threadId: MAIN, requestId: 3 }),
    ]);
    expect(r.events).toEqual([]);
  });
});

describe('codex adapter: turns, usage, rate limits', () => {
  const turn = (status: string, extra: Record<string, unknown> = {}) =>
    n('turn/completed', {
      threadId: MAIN,
      turn: { id: 't1', status, items: [], ...extra },
    });

  it('persists the streamed answer when the final item is missing', () => {
    const r = run([
      n('item/agentMessage/delta', {
        threadId: MAIN,
        turnId: 't1',
        itemId: 'a1',
        delta: 'All done',
      }),
      turn('completed'),
    ]);
    expect(lastItems(r.events).get('a1')).toMatchObject({
      kind: 'assistant',
      text: 'All done',
    });
  });

  it('recovers the prompt and final answer from the completed turn', () => {
    const r = run([
      turn('completed', {
        items: [
          {
            type: 'userMessage',
            id: 'u1',
            content: [{ type: 'text', text: 'What is left?' }],
          },
          { type: 'agentMessage', id: 'a1', text: 'All done' },
        ],
      }),
    ]);
    expect(lastItems(r.events).get('u1')).toMatchObject({
      kind: 'user',
      text: 'What is left?',
    });
    expect(lastItems(r.events).get('a1')).toMatchObject({
      kind: 'assistant',
      text: 'All done',
    });
  });

  it('warns with the error message on a failed turn and clears streaming', () => {
    const r = run([
      n('item/agentMessage/delta', {
        threadId: MAIN,
        turnId: 't1',
        itemId: 'a1',
        delta: 'partial',
      }),
      turn('failed', { error: { message: 'Quota exceeded' } }),
    ]);
    expect(r.events).toContainEqual({
      type: 'warning',
      text: 'Quota exceeded',
    });
    expect(r.events.at(-1)).toEqual({ type: 'streaming', text: '' });
  });

  it('settles tools left running when a turn is interrupted', () => {
    const r = run([
      item('item/started', {
        type: 'commandExecution',
        id: 'c1',
        command: 'sleep 99',
        status: 'inProgress',
      }),
      turn('interrupted'),
    ]);
    expect(lastItems(r.events).get('c1')).toMatchObject({
      status: 'error',
      stopped: true,
    });
  });

  it('a command with no end is stopped when its turn completes, running until then', () => {
    const started = item('item/started', {
      type: 'commandExecution',
      id: 'c1',
      command: 'sleep 99',
      status: 'inProgress',
    });
    expect(lastItems(run([started]).events).get('c1')).toMatchObject({
      status: 'running',
    });
    expect(
      lastItems(run([started, turn('completed')]).events).get('c1'),
    ).toMatchObject({ status: 'error', stopped: true });
  });

  it('completed turns emit no warning', () => {
    expect(run([turn('completed')]).events).toEqual([]);
  });

  it('computes contextPct from the last request against the window', () => {
    const r = run([
      n('thread/tokenUsage/updated', {
        threadId: MAIN,
        turnId: 't1',
        tokenUsage: {
          total: { totalTokens: 900_000 },
          last: { totalTokens: 64_600 },
          modelContextWindow: 258_400,
        },
      }),
    ]);
    expect(r.events).toEqual([
      {
        type: 'usage',
        usage: { contextPct: 25, contextTokens: 64600, contextWindow: 258400 },
      },
    ]);
  });

  it('falls back to total, and skips usage with no window or another thread', () => {
    const fallback = run([
      n('thread/tokenUsage/updated', {
        threadId: MAIN,
        tokenUsage: { total: { totalTokens: 500 }, modelContextWindow: 1000 },
      }),
    ]);
    expect(fallback.events).toEqual([
      {
        type: 'usage',
        usage: { contextPct: 50, contextTokens: 500, contextWindow: 1000 },
      },
    ]);
    const none = run([
      n('thread/tokenUsage/updated', {
        threadId: MAIN,
        tokenUsage: { total: { totalTokens: 500 }, modelContextWindow: null },
      }),
      n('thread/tokenUsage/updated', {
        threadId: 'other',
        tokenUsage: { total: { totalTokens: 500 }, modelContextWindow: 1000 },
      }),
    ]);
    expect(none.events).toEqual([]);
  });

  it('maps rate limit windows by duration', () => {
    const r = run([
      n('account/rateLimits/updated', {
        rateLimits: {
          primary: {
            usedPercent: 12.5,
            windowDurationMins: 10080,
            resetsAt: 2000,
          },
          secondary: {
            usedPercent: 40,
            windowDurationMins: 300,
            resetsAt: 1000,
          },
        },
      }),
    ]);
    expect(r.events).toEqual([
      {
        type: 'usage',
        usage: {
          fiveHourPct: 40,
          fiveHourResetsAt: 1000,
          weekPct: 12.5,
          weekResetsAt: 2000,
        },
      },
    ]);
  });

  it('falls back to primary = 5 hours, secondary = week', () => {
    const r = run([
      n('account/rateLimits/updated', {
        rateLimits: {
          primary: { usedPercent: 3, windowDurationMins: null, resetsAt: 7 },
          secondary: { usedPercent: 9 },
        },
      }),
    ]);
    expect(r.events).toEqual([
      {
        type: 'usage',
        usage: { fiveHourPct: 3, fiveHourResetsAt: 7, weekPct: 9 },
      },
    ]);
  });

  it('turnEndItem and turnPaths build the row the proxy adds', () => {
    const r = run([
      item('item/completed', {
        type: 'fileChange',
        id: 'f1',
        changes: [{ path: 'a.ts', kind: { type: 'update' } }],
      }),
      item('item/completed', { type: 'agentMessage', id: 'a1', text: 'Done.' }),
    ]);
    expect(turnPaths(r.state, 1)).toEqual(['/repo/a.ts']);
    expect(turnPaths(r.state, 2)).toEqual([]);
    expect(turnEndItem(1, ['/repo/a.ts'])).toEqual({
      kind: 'turnEnd',
      id: 'turnEnd-1',
      turn: 1,
      paths: ['/repo/a.ts'],
    });
  });
});

describe('codex adapter: sub-agents', () => {
  const spawn = (
    kind: 'item/started' | 'item/completed',
    extra: Record<string, unknown> = {},
  ) =>
    item(kind, {
      type: 'collabAgentToolCall',
      id: 's1',
      tool: 'spawnAgent',
      status: kind === 'item/started' ? 'inProgress' : 'completed',
      senderThreadId: MAIN,
      receiverThreadIds: kind === 'item/started' ? [] : [SUB],
      prompt: 'Find the bug\nLook in src/',
      model: 'gpt-5.5',
      agentsStates:
        kind === 'item/started' ? {} : { [SUB]: { status: 'running' } },
      ...extra,
    });

  const card = (events: ProxyEvent[]): SubagentItem | undefined => {
    const c = lastItems(events).get(`s1:${SUB}`);
    return c?.kind === 'subagent' ? c : undefined;
  };

  const end = (threadId: string, status: string) =>
    n('turn/completed', { threadId, turn: { id: 't1', status } });
  it.each([
    ['completed', 'done'],
    ['interrupted', 'stopped'],
    ['failed', 'failed'],
  ])(
    'uses a child turn ending as %s without a parent activity',
    (status, expected) => {
      const result = run([spawn('item/completed'), end(SUB, status)]);
      expect(card(result.events)).toMatchObject({
        status: expected,
        endedAt: 2000,
      });
      const resumed = run(
        [
          n('turn/started', {
            threadId: SUB,
            turn: { id: 'next', status: 'inProgress' },
          }),
        ],
        result.state,
      );
      expect(card(resumed.events)?.status).toBe('running');
      expect(card(resumed.events)?.endedAt).toBeUndefined();
    },
  );

  it('stops running cards throughout the tree on parent interruption, but not normal completion', () => {
    const nested = item(
      'item/completed',
      {
        type: 'subAgentActivity',
        id: 'deep',
        agentThreadId: 'child',
        agentPath: '/root/helper/child',
        kind: 'started',
      },
      SUB,
    );
    const before = run([
      spawn('item/completed'),
      nested,
      end(MAIN, 'completed'),
    ]);
    expect(card(before.events)?.status).toBe('running');
    const after = run([end(MAIN, 'interrupted')], before.state);
    expect(card(after.events)?.status).toBe('stopped');
    expect(
      after.state.sub.get('s1:' + SUB)?.items.get('deep:child'),
    ).toMatchObject({ status: 'stopped' });
    expect(after.events).toContainEqual(
      expect.objectContaining({
        type: 'subItems',
        items: [expect.objectContaining({ status: 'stopped' })],
      }),
    );
  });

  it('replays interrupted interactions without reviving old work or losing successful results', () => {
    const activity = (id: string, kind: string) => ({
      type: 'subAgentActivity',
      agentThreadId: id,
      agentPath: '/root/' + id,
      id,
      kind,
    });
    const turns = [
      TurnSchema.parse({
        id: 'first',
        status: 'completed',
        items: [activity('a', 'completed'), activity('b', 'completed')],
      }),
      TurnSchema.parse({
        id: 'next',
        status: 'interrupted',
        items: [activity('a', 'interacted')],
      }),
      TurnSchema.parse({ id: 'verify', status: 'completed' }),
    ];
    const { state } = itemsFromTurns(turns, CWD, MAIN);
    expect(state.items.get('a:a')).toMatchObject({ status: 'stopped' });
    expect(state.items.get('b:b')).toMatchObject({ status: 'done' });
  });

  it('makes one card per receiver thread', () => {
    const r = run([spawn('item/started'), spawn('item/completed')]);
    expect(card(r.events)).toEqual({
      kind: 'subagent',
      id: `s1:${SUB}`,
      turn: 1,
      description: 'Find the bug',
      prompt: 'Find the bug\nLook in src/',
      model: 'gpt-5.5',
      background: true,
      status: 'running',
      agentId: SUB,
      startedAt: 2000,
      toolUses: 0,
    });
    // The spawn call itself never becomes a chat row.
    expect(lastItems(r.events).has('s1')).toBe(false);
  });

  it('routes sub-agent thread items to subItems and updates the card', () => {
    const r = run([
      spawn('item/completed'),
      item(
        'item/started',
        {
          type: 'commandExecution',
          id: 'c9',
          command: 'grep -rn bug src',
          status: 'inProgress',
        },
        SUB,
      ),
      n('item/agentMessage/delta', {
        threadId: SUB,
        turnId: 'ts',
        itemId: 'a9',
        delta: 'sub text',
      }),
      item(
        'item/completed',
        { type: 'agentMessage', id: 'a9', text: 'Found it in parse.ts' },
        SUB,
      ),
    ]);
    // Nothing of the sub-agent reaches the main chat or the stream.
    expect(lastItems(r.events).has('c9')).toBe(false);
    expect(lastItems(r.events).has('a9')).toBe(false);
    expect(r.events.some((e) => e.type === 'streaming')).toBe(false);
    const sub = subItems(r.events, `s1:${SUB}`);
    expect(sub.get('c9')).toMatchObject({ kind: 'tool', name: 'Bash' });
    expect(sub.get('a9')).toMatchObject({
      kind: 'assistant',
      text: 'Found it in parse.ts',
    });
    expect(card(r.events)).toMatchObject({
      toolUses: 1,
      activity: 'Found it in parse.ts',
    });
  });

  it('buffers a sub thread that speaks before its spawn completes', () => {
    const r = run([
      spawn('item/started'),
      item(
        'item/completed',
        { type: 'agentMessage', id: 'a8', text: 'early' },
        SUB,
      ),
      spawn('item/completed'),
    ]);
    expect(lastItems(r.events).has('a8')).toBe(false);
    expect(subItems(r.events, `s1:${SUB}`).get('a8')).toMatchObject({
      text: 'early',
    });
  });

  it('wait / closeAgent update card status, never add rows', () => {
    const r = run([
      spawn('item/completed'),
      item('item/completed', {
        type: 'collabAgentToolCall',
        id: 'w1',
        tool: 'wait',
        status: 'completed',
        receiverThreadIds: [SUB],
        agentsStates: { [SUB]: { status: 'completed', message: 'All done.' } },
      }),
    ]);
    const items = lastItems(r.events);
    expect(items.has('w1')).toBe(false);
    expect(card(r.events)).toMatchObject({
      status: 'done',
      report: 'All done.',
      activity: 'All done.',
      endedAt: 2000,
    });
    const closed = run(
      [
        item('item/completed', {
          type: 'collabAgentToolCall',
          id: 'k1',
          tool: 'closeAgent',
          status: 'completed',
          receiverThreadIds: [SUB],
          agentsStates: { [SUB]: { status: 'shutdown' } },
        }),
      ],
      r.state,
    );
    // Closing a finished agent leaves it done.
    expect(closed.events).toEqual([]);
    const early = run([
      spawn('item/completed'),
      item('item/completed', {
        type: 'collabAgentToolCall',
        id: 'k1',
        tool: 'closeAgent',
        status: 'completed',
        receiverThreadIds: [SUB],
        agentsStates: { [SUB]: { status: 'shutdown' } },
      }),
    ]);
    expect(card(early.events)).toMatchObject({ status: 'stopped' });
  });

  it('maps agent states: errored -> failed, interrupted -> stopped', () => {
    const r = run([
      spawn('item/completed', {
        agentsStates: { [SUB]: { status: 'errored', message: 'crash' } },
      }),
    ]);
    expect(card(r.events)).toMatchObject({ status: 'failed', report: 'crash' });
  });

  it('keeps sub-agent usage out of the main context', () => {
    const r = run([
      spawn('item/completed'),
      n('thread/tokenUsage/updated', {
        threadId: SUB,
        tokenUsage: { total: { totalTokens: 900 }, modelContextWindow: 1000 },
      }),
    ]);
    expect(r.events.some((e) => e.type === 'usage')).toBe(false);
  });
});

describe('codex adapter: history', () => {
  it('rebuilds items from turns with turnEnd rows', () => {
    const turns = [
      {
        id: 'turn-a',
        status: 'completed',
        items: [
          {
            type: 'userMessage',
            id: 'u1',
            content: [{ type: 'text', text: 'fix it' }],
          },
          {
            type: 'fileChange',
            id: 'f1',
            status: 'completed',
            changes: [{ path: 'a.ts', kind: { type: 'update' } }],
          },
          { type: 'agentMessage', id: 'a1', text: 'Fixed. More.' },
        ],
      },
      {
        id: 'turn-b',
        status: 'completed',
        items: [
          {
            type: 'userMessage',
            id: 'u2',
            content: [{ type: 'text', text: 'spawn' }],
          },
          {
            type: 'collabAgentToolCall',
            id: 's1',
            tool: 'spawnAgent',
            receiverThreadIds: [SUB],
            prompt: 'go',
            agentsStates: { [SUB]: { status: 'running' } },
          },
          { type: 'weird' },
        ],
      },
      {
        id: 'turn-c',
        status: 'inProgress',
        items: [
          {
            type: 'userMessage',
            id: 'u3',
            content: [{ type: 'text', text: 'still going' }],
          },
        ],
      },
    ].map((t) => TurnSchema.parse(t));
    const r = itemsFromTurns(turns, CWD);
    expect(r.turnIds).toEqual(['turn-a', 'turn-b', 'turn-c']);
    expect(r.items.map((i) => `${i.kind}:${i.id}:${i.turn}`)).toEqual([
      'user:u1:1',
      'tool:f1:1',
      'assistant:a1:1',
      'turnEnd:turnEnd-1:1',
      'user:u2:2',
      `subagent:s1:${SUB}:2`,
      'turnEnd:turnEnd-2:2',
      'user:u3:3',
    ]);
    expect(r.items[3]).toEqual({
      kind: 'turnEnd',
      id: 'turnEnd-1',
      turn: 1,
      paths: ['/repo/a.ts'],
    });
    expect(r.items[5]).toMatchObject({ status: 'running', agentId: SUB });
    // The returned state continues live: a later wait updates the card.
    const live = reduceCodexNotification(
      r.state,
      n('item/completed', {
        threadId: MAIN,
        turnId: 't4',
        item: {
          type: 'collabAgentToolCall',
          id: 'k1',
          tool: 'closeAgent',
          receiverThreadIds: [SUB],
          agentsStates: { [SUB]: { status: 'shutdown' } },
        },
      }),
      { turn: 4, now: 1, cwd: CWD },
    );
    expect(live.events).toHaveLength(1);
    expect(lastItems(live.events).get(`s1:${SUB}`)).toMatchObject({
      status: 'stopped',
    });
  });
});

describe('codex adapter: history replay cost', () => {
  it('replays 50 turns / 7,000 items in linear time', () => {
    const turns = Array.from({ length: 50 }, (_, t) =>
      TurnSchema.parse({
        id: `turn-${t}`,
        status: 'completed',
        items: Array.from({ length: 140 }, (_, i) => {
          const id = `t${t}-i${i}`;
          if (i === 0)
            return {
              type: 'userMessage',
              id,
              content: [{ type: 'text', text: `prompt ${t}` }],
            };
          if (i % 3 === 0)
            return {
              type: 'fileChange',
              id,
              status: 'completed',
              changes: [{ path: `f${i}.ts`, kind: { type: 'update' } }],
            };
          if (i % 3 === 1)
            return {
              type: 'commandExecution',
              id,
              command: `/bin/zsh -lc 'echo ${i}'`,
              status: 'completed',
              exitCode: 0,
              aggregatedOutput: `${i}\n`,
            };
          return { type: 'agentMessage', id, text: `step ${i}` };
        }),
      }),
    );
    const t0 = performance.now();
    const r = itemsFromTurns(turns, CWD, MAIN);
    const ms = performance.now() - t0;
    // 7,000 items + 50 turnEnd rows.
    expect(r.items).toHaveLength(7050);
    expect(r.items[140]).toMatchObject({ kind: 'turnEnd', turn: 1 });
    expect((r.items[140] as { paths: string[] }).paths).toHaveLength(46);
    expect(ms).toBeLessThan(500);
    // The returned state is no longer written in place: the live reducer copies.
    const before = r.state.items;
    const live = reduceCodexNotification(
      r.state,
      item('item/completed', { type: 'agentMessage', id: 'x', text: 'hi' }),
      { turn: 51, now: 1, cwd: CWD },
    );
    expect(live.state.items).not.toBe(before);
    expect(before.has('x')).toBe(false);
  });
});

it('keeps each Codex image generation as a separate image without relaying the result or prompt', () => {
  const items = lastItems(
    run(
      ['a', 'b'].map((id) =>
        item('item/completed', {
          type: 'imageGeneration',
          id,
          status: 'completed',
          result: 'secret',
          revisedPrompt: 'private',
          savedPath: `/c/generated_images/session/${id}.png`,
        }),
      ),
    ).events,
  );
  expect([...items.values()]).toEqual(
    ['a', 'b'].map((id) => ({
      kind: 'assistant',
      turn: 1,
      text: 'Generated image',
      id,
      generatedImage: `/c/generated_images/session/${id}.png`,
    })),
  );
});

it('keeps structured tool output, destinations and typed media without credentials or encoded bytes', () => {
  const rows = run([
    item('item/completed', {
      type: 'mcpToolCall',
      id: 'rich',
      server: 'docs',
      tool: 'open',
      arguments: { apiKey: 'privateToken' },
      result: {
        content: [
          { type: 'text', text: 'first' },
          { type: 'image', mimeType: 'image/png', data: 'c2VjcmV0' },
          {
            type: 'resource_link',
            name: 'Full report',
            uri: 'https://example.net/report',
          },
          {
            type: 'resource',
            resource: { uri: 'file:///tmp/readme', text: 'Read me' },
          },
          { type: 'audio', mimeType: 'audio/wav', data: 'YWJjZA==' },
        ],
        structuredContent: { title: 'Report', password: 'confidential' },
      },
    }),
  ]).state.items;
  expect(rows.get('rich')).toMatchObject({
    kind: 'tool',
    resultText: 'first',
    links: ['https://example.net/report'],
    blocks: [
      { kind: 'text' },
      { kind: 'image' },
      { kind: 'resource', href: 'https://example.net/report' },
      { kind: 'resource', href: 'file:///tmp/readme' },
      { kind: 'audio' },
      { kind: 'json' },
    ],
  });
  expect(JSON.stringify(rows.get('rich'))).not.toMatch(
    /confidential|privateToken|c2VjcmV0|YWJjZA==/,
  );
});

it('keeps final reviews, revises plan steps in place, and reconciles activity with spawn cards', () => {
  const plan = (status: string) =>
    n('turn/plan/updated', {
      threadId: MAIN,
      turnId: 't1',
      plan: [{ step: 'Inspect', status }],
    });
  const activity = (kind: string) =>
    item('item/completed', {
      type: 'subAgentActivity',
      id: kind,
      kind,
      agentThreadId: SUB,
      agentPath: 'helper',
    });
  const rows = run([
    plan('pending'),
    plan('completed'),
    activity('started'),
    item('item/completed', {
      type: 'collabAgentToolCall',
      tool: 'spawnAgent',
      id: 'spawn',
      receiverThreadIds: [SUB],
    }),
    activity('completed'),
    item('item/completed', {
      type: 'exitedReviewMode',
      id: 'review',
      review: 'Fix app.ts:15',
    }),
  ]).state.items;
  expect([...rows.values()]).toMatchObject([
    { kind: 'assistant', text: expect.stringContaining('✓ Inspect') },
    { kind: 'subagent', status: 'done' },
    { kind: 'assistant', text: expect.stringContaining('Fix app.ts:15') },
  ]);
});

it('handles progress, patches, waits, output-only and dynamic tools without revealing hook prompts', () => {
  const props = { threadId: MAIN, turnId: 't1' };
  const rows = run([
    item('item/started', {
      type: 'commandExecution',
      id: 'cmd',
      command: 'ls',
    }),
    n('item/commandExecution/outputDelta', {
      ...props,
      itemId: 'cmd',
      delta: 'stdout',
    }),
    n('item/fileChange/patchUpdated', {
      ...props,
      itemId: 'patch',
      changes: [{ path: 'a.ts', kind: { type: 'add' }, diff: '+line' }],
    }),
    item('item/completed', {
      type: 'hookPrompt',
      id: 'hook',
      fragments: [{ text: 'private instruction' }],
    }),
    item('item/completed', {
      type: 'dynamicToolCall',
      id: 'dyn',
      tool: 'lookup',
      arguments: {},
      contentItems: [{ type: 'inputText', text: 'success' }],
    }),
    item('item/completed', {
      type: 'functionCallOutput',
      id: 'fn',
      name: 'query',
      output: [{ type: 'input_text', text: 'result' }],
    }),
    item('item/completed', { type: 'sleep', id: 'wait', durationMs: 1000 }),
  ]).state.items;
  expect(rows.get('cmd')).toMatchObject({ resultText: 'stdout' });
  expect(rows.get('patch')).toMatchObject({
    paths: ['/repo/a.ts'],
    resultText: '+line',
  });
  expect(rows.get('dyn')).toMatchObject({ resultText: 'success' });
  expect(rows.get('fn')).toMatchObject({ resultText: 'result' });
  expect(rows.get('wait')).toMatchObject({ name: 'Wait' });
  expect(JSON.stringify([...rows.values()])).not.toContain(
    'private instruction',
  );
});

it('keeps parent messages in the main chat when a child reports /root activity', () => {
  const root = {
    type: 'subAgentActivity',
    id: 'root-call',
    kind: 'started',
    agentThreadId: MAIN,
    agentPath: '/root',
  };
  const spawn = {
    type: 'collabAgentToolCall',
    id: 'spawn',
    tool: 'spawnAgent',
    receiverThreadIds: [SUB],
    prompt: 'review',
  };
  const reply = { type: 'agentMessage', id: 'answer', text: 'Finished' };
  const { state } = run([
    item('item/completed', spawn),
    item('item/completed', root, SUB),
    item('item/completed', reply),
  ]);
  expect(state.subThreads.has(MAIN)).toBe(false);
  expect(state.subThreads.get(SUB)).toBe('spawn:' + SUB);
  expect(state.items.get('answer')).toMatchObject({
    kind: 'assistant',
    text: 'Finished',
  });
  const replay = itemsFromTurns(
    [TurnSchema.parse({ id: 't1', status: 'completed', items: [root, reply] })],
    CWD,
    MAIN,
  );
  expect(replay.state.subThreads.has(MAIN)).toBe(false);
  expect(replay.items.map((r) => r.kind)).toEqual(['assistant', 'turnEnd']);
});
