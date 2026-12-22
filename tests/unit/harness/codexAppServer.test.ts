// The codex app-server JSON-RPC client against a scripted fake child process.
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  METHOD_NOT_FOUND,
  RpcError,
  startAppServer,
  type AppServerChild,
  type SpawnAppServer,
} from '../../../client/harness/codex/appServer';
import {
  ModelListResultSchema,
  parseNotification,
  parseServerRequest,
  ThreadResumeResultSchema,
  ThreadForkResultSchema,
  ThreadReadResultSchema,
  ThreadStartResultSchema,
  TurnStartResultSchema,
  InitializeResultSchema,
} from '../../../client/harness/codex/protocol';

class FakeChild extends EventEmitter implements AppServerChild {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed: (NodeJS.Signals | undefined)[] = [];
  sent: unknown[] = [];
  private inBuf = '';
  constructor() {
    super();
    this.stdin.setEncoding('utf8');
    this.stdin.on('data', (c: string) => {
      this.inBuf += c;
      let nl: number;
      while ((nl = this.inBuf.indexOf('\n')) >= 0) {
        const line = this.inBuf.slice(0, nl);
        this.inBuf = this.inBuf.slice(nl + 1);
        this.sent.push(JSON.parse(line));
      }
    });
  }
  kill(signal?: NodeJS.Signals): boolean {
    this.killed.push(signal);
    return true;
  }
  /** Write raw stdout text (may be a partial line). */
  out(text: string): void {
    this.stdout.write(text);
  }
  send(msg: unknown): void {
    this.out(`${JSON.stringify(msg)}\n`);
  }
}

const tick = () => new Promise((r) => setImmediate(r));

function setup(extra: Partial<Parameters<typeof startAppServer>[0]> = {}) {
  const child = new FakeChild();
  const calls: { cmd: string; args: string[]; cwd: string }[] = [];
  const spawn: SpawnAppServer = (cmd, args, o) => {
    calls.push({ cmd, args, cwd: o.cwd });
    return child;
  };
  const server = startAppServer({
    bin: '/usr/local/bin/codex',
    cwd: '/work',
    env: {},
    spawn,
    ...extra,
  });
  return { child, server, calls };
}

function lastSent(child: FakeChild): Record<string, unknown> {
  const m = child.sent[child.sent.length - 1];
  const r = z.record(z.string(), z.unknown()).safeParse(m);
  if (!r.success) throw new Error('not an object');
  return r.data;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('startAppServer', () => {
  it('spawns `<bin> app-server` in cwd', () => {
    const { calls } = setup();
    expect(calls).toEqual([
      { cmd: '/usr/local/bin/codex', args: ['app-server'], cwd: '/work' },
    ]);
  });

  it('refuses a bare or relative bin', () => {
    for (const bin of ['codex', './codex', 'bin/codex'])
      expect(() =>
        startAppServer({
          bin,
          cwd: '/w',
          env: {},
          spawn: () => new FakeChild(),
        }),
      ).toThrow(/full path/);
  });
});

describe('framing', () => {
  it('handles lines split across chunks, several per chunk, and blank lines', async () => {
    const { child, server } = setup();
    const got: [string, unknown][] = [];
    server.onNotification((m, p) => got.push([m, p]));
    child.out('{"method":"a","par');
    child.out('ams":{"x":1}}\n\n   \n{"method":"b"}\n{"meth');
    await tick();
    expect(got).toEqual([
      ['a', { x: 1 }],
      ['b', undefined],
    ]);
    child.out('od":"c","params":{}}\r\n');
    await tick();
    expect(got.map((g) => g[0])).toEqual(['a', 'b', 'c']);
  });

  it('frames a multi-MB line arriving in many chunks in linear time', async () => {
    const { child, server } = setup();
    const p = server.request('thread/turns/list', {}, { timeoutMs: 0 });
    await tick();
    const text = 'x'.repeat(32 * 1024 * 1024);
    const line = `${JSON.stringify({ id: 1, result: { text } })}\n`;
    const CHUNK = 16 * 1024;
    const t0 = performance.now();
    // Straight to the data listener: one call per chunk, as a pipe delivers it.
    for (let i = 0; i < line.length; i += CHUNK)
      child.stdout.emit('data', line.slice(i, i + CHUNK));
    const r = z.object({ text: z.string() }).parse(await p);
    const ms = performance.now() - t0;
    expect(r.text.length).toBe(text.length);
    // Rescanning the buffer per chunk took tens of seconds here.
    expect(ms).toBeLessThan(5000);
  });

  it('drops a line over the size limit and fails its request', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { child, server } = setup({ maxLineLength: 1000 });
    const got: string[] = [];
    server.onNotification((m) => got.push(m));
    const p = server.request('thread/read', {}, { timeoutMs: 0 });
    const caught = p.catch((x: unknown) => x);
    await tick();
    child.out('{"id":1,"result":{"text":"');
    for (let i = 0; i < 5; i++) child.out('y'.repeat(400));
    child.out('"}}\n{"method":"after"}\n');
    await tick();
    expect(await caught).toMatchObject({
      message: expect.stringMatching(/too large/),
    });
    // The stream recovers at the next line.
    expect(got).toEqual(['after']);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('skips lines that are not JSON', async () => {
    const { child, server } = setup();
    const got: string[] = [];
    server.onNotification((m) => got.push(m));
    child.out('not json\n{"method":"ok"}\n');
    await tick();
    expect(got).toEqual(['ok']);
  });
});

describe('request', () => {
  it('resolves with the matching result', async () => {
    const { child, server } = setup();
    const a = server.request('thread/read', { threadId: 't' });
    const b = server.request('model/list');
    await tick();
    expect(child.sent).toEqual([
      { id: 1, method: 'thread/read', params: { threadId: 't' } },
      { id: 2, method: 'model/list' },
    ]);
    child.send({ id: 2, result: { data: [] } });
    child.send({ id: 1, result: { ok: true } });
    await expect(a).resolves.toEqual({ ok: true });
    await expect(b).resolves.toEqual({ data: [] });
  });

  it('rejects an error reply with RpcError carrying the code', async () => {
    const { child, server } = setup();
    const p = server.request('turn/start', {});
    await tick();
    child.send({ id: 1, error: { code: -32600, message: 'bad turn' } });
    const e = await p.catch((x: unknown) => x);
    expect(e).toBeInstanceOf(RpcError);
    expect(e).toMatchObject({ code: -32600, message: 'bad turn' });
  });

  it('times out', async () => {
    vi.useFakeTimers();
    const { server } = setup();
    const p = server.request('thread/resume', {}, { timeoutMs: 50 });
    const caught = p.catch((x: unknown) => x);
    vi.advanceTimersByTime(60);
    expect(await caught).toMatchObject({
      message: expect.stringMatching(/timed out/),
    });
  });

  it('call() parses the result and rejects a mismatch', async () => {
    const { child, server } = setup();
    const good = server.call('x', {}, z.object({ n: z.number() }));
    const bad = server.call('y', {}, z.object({ n: z.number() }));
    await tick();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    child.send({ id: 1, result: { n: 3, extra: true } });
    child.send({ id: 2, result: { n: 'no' } });
    await expect(good).resolves.toEqual({ n: 3 });
    await expect(bad).rejects.toThrow(/unexpected result/);
    spy.mockRestore();
  });
});

describe('notify and initialize', () => {
  it('sends initialize with clientInfo, then initialized', async () => {
    const { child, server } = setup();
    const p = server.initialize({ version: '1.2.3' });
    await tick();
    expect(child.sent[0]).toEqual({
      id: 1,
      method: 'initialize',
      params: {
        clientInfo: { name: 'ugly-code', title: 'ugly-code', version: '1.2.3' },
        capabilities: { experimentalApi: true, requestAttestation: false },
      },
    });
    child.send({
      id: 1,
      result: {
        userAgent: 'codex/0.179.0',
        codexHome: '/h/.codex',
        platformOs: 'macos',
      },
    });
    await expect(p).resolves.toMatchObject({ userAgent: 'codex/0.179.0' });
    await tick();
    expect(child.sent[1]).toEqual({ method: 'initialized' });
  });

  it('notify writes a message with no id', async () => {
    const { child, server } = setup();
    server.notify('x', { a: 1 });
    await tick();
    expect(child.sent).toEqual([{ method: 'x', params: { a: 1 } }]);
  });
});

describe('server requests', () => {
  it('answers with the handler result, echoing a string id', async () => {
    const { child, server } = setup();
    server.onServerRequest(
      'item/fileChange/requestApproval',
      async (params) => {
        await tick();
        expect(params).toEqual({ itemId: 'i1' });
        return { decision: 'accept' };
      },
    );
    child.send({
      id: 'srv-1',
      method: 'item/fileChange/requestApproval',
      params: { itemId: 'i1' },
    });
    await tick();
    await tick();
    await tick();
    expect(lastSent(child)).toEqual({
      id: 'srv-1',
      result: { decision: 'accept' },
    });
  });

  it('answers an unknown method with -32601', async () => {
    const { child } = setup();
    child.send({ id: 7, method: 'item/tool/call', params: {} });
    await tick();
    await tick();
    expect(lastSent(child)).toMatchObject({
      id: 7,
      error: { code: METHOD_NOT_FOUND },
    });
  });

  it('a throwing handler answers an error', async () => {
    const { child, server } = setup();
    server.onServerRequest('a', () => {
      throw new RpcError(-32000, 'nope');
    });
    server.onServerRequest('b', () => {
      throw new Error('boom');
    });
    child.send({ id: 1, method: 'a' });
    child.send({ id: 2, method: 'b' });
    for (let i = 0; i < 4; i++) await tick();
    expect(child.sent).toEqual([
      { id: 1, error: { code: -32000, message: 'nope' } },
      { id: 2, error: { code: -32603, message: 'boom' } },
    ]);
  });
});

describe('exit and close', () => {
  it('rejects pending requests and reports the stderr tail', async () => {
    const { child, server } = setup();
    const exits: [number | null, string][] = [];
    server.onExit((c, t) => exits.push([c, t]));
    const p = server.request('thread/start', {});
    child.stderr.write('x'.repeat(5000));
    child.stderr.write('\nfatal: auth missing\n');
    await tick();
    child.emit('exit', 1, null);
    await expect(p).rejects.toThrow(/exited \(code 1\): fatal: auth missing/);
    expect(exits).toHaveLength(1);
    expect(exits[0][0]).toBe(1);
    expect(exits[0][1].length).toBe(4096);
    expect(exits[0][1].endsWith('fatal: auth missing\n')).toBe(true);
    expect(server.exited).toBe(true);
    await expect(server.request('x')).rejects.toThrow(/not running/);
  });

  it('a spawn error counts as an exit', async () => {
    const { child, server } = setup();
    const p = server.request('initialize', {});
    child.emit('error', new Error('spawn ENOENT'));
    await expect(p).rejects.toThrow(/ENOENT/);
  });

  it('close() ends stdin, then SIGTERM after 3 s', async () => {
    vi.useFakeTimers();
    const { child, server } = setup();
    let ended = false;
    child.stdin.on('finish', () => {
      ended = true;
    });
    const closed = server.close();
    await vi.advanceTimersByTimeAsync(10);
    expect(ended).toBe(true);
    expect(child.killed).toEqual([]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(child.killed).toEqual(['SIGTERM']);
    child.emit('exit', null, 'SIGTERM');
    await closed;
    await vi.advanceTimersByTimeAsync(5000);
    expect(child.killed).toEqual(['SIGTERM']);
  });
});

describe('protocol schemas', () => {
  const turn = {
    id: 'turn-1',
    status: 'completed',
    error: null,
    items: [
      {
        type: 'userMessage',
        id: 'u',
        clientId: null,
        content: [{ type: 'text', text: 'hi', text_elements: [] }],
      },
      {
        type: 'agentMessage',
        id: 'a',
        text: 'hello',
        phase: null,
        moderation: null,
      },
      { type: 'reasoning', id: 'r', summary: ['s'], content: [] },
      {
        type: 'commandExecution',
        id: 'c',
        command: 'ls',
        cwd: '/w',
        status: 'completed',
        aggregatedOutput: 'a\n',
        exitCode: 0,
        commandActions: [],
      },
      {
        type: 'fileChange',
        id: 'f',
        status: 'completed',
        changes: [
          {
            path: '/w/a.ts',
            kind: { type: 'update', move_path: null },
            diff: '@@',
          },
        ],
      },
      {
        type: 'mcpToolCall',
        id: 'm',
        server: 's',
        tool: 't',
        status: 'completed',
        arguments: { q: 1 },
        result: { content: [], structuredContent: null, _meta: null },
        error: null,
      },
      {
        type: 'webSearch',
        id: 'w',
        query: 'zod',
        action: { type: 'search', query: 'zod', queries: null },
      },
      { type: 'imageView', id: 'iv', path: '/w/a.png' },
      {
        type: 'collabAgentToolCall',
        id: 'cb',
        tool: 'spawnAgent',
        status: 'completed',
        senderThreadId: 't',
        receiverThreadIds: ['t2'],
        prompt: 'Do X\nmore',
        agentsStates: { t2: { status: 'running', message: null } },
      },
      { type: 'plan', id: 'p', text: '1. a' },
      { type: 'contextCompaction', id: 'cc' },
      { type: 'futureActivity', id: 'unknown' },
      { type: 'sleep', id: 'zz', durationMs: 5 },
      { type: 'commandExecution', id: 'broken' },
    ],
  };
  const thread = {
    id: 't',
    cwd: '/w',
    turns: [turn],
    name: null,
    preview: 'hi',
  };

  it('parses every item type, with a passthrough for the rest', () => {
    const r = ThreadReadResultSchema.parse({ thread });
    const items = r.thread.turns[0].items;
    expect(items.map((i) => i.type)).toEqual([
      'userMessage',
      'agentMessage',
      'reasoning',
      'commandExecution',
      'fileChange',
      'mcpToolCall',
      'webSearch',
      'imageView',
      'collabAgentToolCall',
      'plan',
      'contextCompaction',
      'other',
      'sleep',
      'commandExecution',
    ]);
    const other = items[11];
    expect(other.type === 'other' && other.rawType).toBe('futureActivity');
    expect(items[12]).toMatchObject({ type: 'sleep', durationMs: 5 });
    // A known type that lost a required field still parses (defaults fill in).
    const broken = items[13];
    expect(broken.type === 'commandExecution' && broken.command).toBe('');
    const collab = items[8];
    expect(
      collab.type === 'collabAgentToolCall' && collab.agentsStates.t2.status,
    ).toBe('running');
  });

  it('parses the request results', () => {
    expect(
      InitializeResultSchema.safeParse({ userAgent: 'u', codexHome: '/h' })
        .success,
    ).toBe(true);
    for (const s of [
      ThreadStartResultSchema,
      ThreadResumeResultSchema,
      ThreadForkResultSchema,
    ])
      expect(
        s.parse({
          thread,
          model: 'gpt-5',
          modelProvider: 'openai',
          cwd: '/w',
          reasoningEffort: null,
        }).thread.id,
      ).toBe('t');
    expect(
      TurnStartResultSchema.parse({
        turn: { ...turn, items: [], status: 'inProgress' },
      }).turn.id,
    ).toBe('turn-1');
    const models = ModelListResultSchema.parse({
      data: [
        {
          id: 'gpt-5',
          displayName: 'GPT-5',
          description: 'd',
          hidden: false,
          isDefault: true,
          supportedReasoningEfforts: [
            { reasoningEffort: 'low', description: '' },
          ],
          defaultReasoningEffort: 'medium',
        },
      ],
      nextCursor: null,
    });
    expect(models.data[0].supportedReasoningEfforts[0].reasoningEffort).toBe(
      'low',
    );
  });

  it('parses each notification and ignores the rest', () => {
    const samples: [string, unknown][] = [
      [
        'turn/started',
        { threadId: 't', turn: { ...turn, items: [], status: 'inProgress' } },
      ],
      [
        'turn/completed',
        {
          threadId: 't',
          turn: {
            ...turn,
            status: 'failed',
            error: { message: 'x', codexErrorInfo: 'other' },
          },
        },
      ],
      [
        'item/started',
        {
          threadId: 't',
          turnId: 'turn-1',
          item: turn.items[1],
          startedAtMs: 1,
        },
      ],
      [
        'item/completed',
        {
          threadId: 't',
          turnId: 'turn-1',
          item: turn.items[3],
          completedAtMs: 2,
        },
      ],
      [
        'item/agentMessage/delta',
        { threadId: 't', turnId: 'turn-1', itemId: 'a', delta: 'he' },
      ],
      [
        'thread/tokenUsage/updated',
        {
          threadId: 't',
          turnId: 'turn-1',
          tokenUsage: {
            total: { totalTokens: 10 },
            last: { totalTokens: 2 },
            modelContextWindow: 100,
          },
        },
      ],
      [
        'account/rateLimits/updated',
        {
          rateLimits: {
            primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 5 },
            secondary: null,
          },
        },
      ],
      [
        'error',
        {
          error: { message: 'oops' },
          willRetry: true,
          threadId: 't',
          turnId: 'turn-1',
        },
      ],
      ['warning', { threadId: null, message: 'careful' }],
      ['serverRequest/resolved', { threadId: 't', requestId: 4 }],
    ];
    for (const [m, p] of samples)
      expect(parseNotification(m, p)?.method).toBe(m);
    expect(parseNotification('thread/started', {})).toBeNull();
    expect(parseNotification('turn/started', { nope: 1 })).toBeNull();
    const usage = parseNotification(samples[5][0], samples[5][1]);
    expect(
      usage?.method === 'thread/tokenUsage/updated' &&
        usage.params.tokenUsage.modelContextWindow,
    ).toBe(100);
  });

  it('parses each server request', () => {
    const scoped = { threadId: 't', turnId: 'u', itemId: 'i', startedAtMs: 1 };
    const samples: [string, unknown][] = [
      [
        'item/commandExecution/requestApproval',
        {
          ...scoped,
          kind: 'command',
          command: 'rm -rf x',
          cwd: '/w',
          reason: 'why',
          environmentId: null,
        },
      ],
      [
        'item/fileChange/requestApproval',
        { ...scoped, reason: null, grantRoot: '/w' },
      ],
      [
        'item/permissions/requestApproval',
        {
          ...scoped,
          cwd: '/w',
          reason: 'net',
          environmentId: null,
          permissions: { network: { enabled: true }, fileSystem: null },
        },
      ],
      [
        'item/tool/requestUserInput',
        {
          ...scoped,
          isBlocking: true,
          autoResolutionMs: null,
          questions: [
            {
              id: 'q1',
              header: 'H',
              question: 'Pick?',
              isOther: true,
              isSecret: false,
              options: [{ label: 'A', description: 'a' }],
            },
          ],
        },
      ],
      [
        'mcpServer/elicitation/request',
        {
          threadId: 't',
          turnId: null,
          serverName: 's',
          environmentId: null,
          mode: 'form',
          _meta: null,
          message: 'ok?',
          requestedSchema: { type: 'object', properties: {} },
        },
      ],
      [
        'execCommandApproval',
        {
          conversationId: 't',
          callId: 'c',
          approvalId: null,
          command: ['ls', '-la'],
          cwd: '/w',
          reason: null,
          parsedCmd: [],
        },
      ],
      [
        'applyPatchApproval',
        {
          conversationId: 't',
          callId: 'c',
          fileChanges: { '/w/a': { type: 'add', content: 'x' } },
          reason: null,
          grantRoot: null,
        },
      ],
    ];
    for (const [m, p] of samples)
      expect(parseServerRequest(m, p)?.method).toBe(m);
    expect(parseServerRequest('item/tool/call', {})).toBeNull();
    const q = parseServerRequest(samples[3][0], samples[3][1]);
    expect(
      q?.method === 'item/tool/requestUserInput' &&
        q.params.questions[0].options?.[0].label,
    ).toBe('A');
  });
});
