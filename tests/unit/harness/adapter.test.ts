import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  SDKMessage,
  SessionMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';
import {
  initialAdapterState,
  itemsFromHistory,
  pathsFromToolInput,
  turnEndsFromHistory,
  reduceSdkMessage,
  type AdapterState,
} from '../../../client/harness/claude/adapter';
import type { ChatItem, ProxyEvent } from '../../../shared/harness/types';

function fixture(name: string): SessionMessage[] {
  const raw = readFileSync(join(__dirname, 'fixtures', name), 'utf8');
  return raw
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as SessionMessage)
    .map((r) => ({
      ...r,
      session_id: 's',
      parent_tool_use_id: null,
      parent_agent_id: null,
    }));
}

// Test helper: builds SDK messages from loose literals.
function sdk(m: Record<string, unknown>): SDKMessage {
  return {
    session_id: 's',
    uuid: 'u-' + Math.random().toString(36).slice(2),
    ...m,
  } as unknown as SDKMessage;
}

function run(msgs: SDKMessage[], s: AdapterState = initialAdapterState()) {
  const events: ProxyEvent[] = [];
  for (const m of msgs) {
    const r = reduceSdkMessage(s, m);
    s = r.state;
    events.push(...r.events);
  }
  return { state: s, events };
}

const itemsOf = (events: ProxyEvent[]): ChatItem[] =>
  events.flatMap((e) => (e.type === 'items' ? e.items : []));

describe('reduceSdkMessage', () => {
  it('system/init yields meta with slash commands and model', () => {
    const { events } = run([
      sdk({
        type: 'system',
        subtype: 'init',
        model: 'claude-x',
        slash_commands: ['compact', 'review'],
        cwd: '/p',
      }),
    ]);
    expect(events).toContainEqual({
      type: 'meta',
      slashCommands: ['compact', 'review'],
      model: 'claude-x',
    });
  });

  it('user message increments turn', () => {
    const { state, events } = run([
      sdk({
        type: 'user',
        message: { role: 'user', content: 'hi' },
        parent_tool_use_id: null,
      }),
      sdk({
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: 'again' }] },
        parent_tool_use_id: null,
      }),
    ]);
    expect(state.turn).toBe(2);
    expect(itemsOf(events).map((i) => [i.kind, i.turn])).toEqual([
      ['user', 1],
      ['user', 2],
    ]);
  });

  it('assistant text and tool_use become items with the current turn', () => {
    const { events } = run([
      sdk({
        type: 'user',
        message: { role: 'user', content: 'go' },
        parent_tool_use_id: null,
      }),
      sdk({
        type: 'assistant',
        uuid: 'a1',
        parent_tool_use_id: null,
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'hmm' },
            { type: 'text', text: 'Looking.' },
            {
              type: 'tool_use',
              id: 'tu1',
              name: 'Read',
              input: { file_path: '/p/a.ts' },
            },
          ],
        },
      }),
    ]);
    const items = itemsOf(events);
    expect(items).toContainEqual({
      kind: 'assistant',
      id: 'a1',
      turn: 1,
      text: 'Looking.',
    });
    expect(items).toContainEqual({
      kind: 'tool',
      id: 'tu1',
      turn: 1,
      name: 'Read',
      input: { file_path: '/p/a.ts' },
      status: 'running',
      paths: [],
    });
  });

  it('tool_result marks the tool item done and stores a 2,000-char-capped resultText', () => {
    const big = 'x'.repeat(5000);
    const { state, events } = run([
      sdk({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'tu1',
              name: 'Bash',
              input: { command: 'ls' },
            },
          ],
        },
      }),
      sdk({
        type: 'user',
        parent_tool_use_id: null,
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'tu1',
              content: [{ type: 'text', text: big }],
            },
          ],
        },
      }),
    ]);
    const tool = state.items.get('tu1');
    expect(tool).toMatchObject({ kind: 'tool', status: 'done' });
    expect(tool?.kind === 'tool' && tool.resultText?.length).toBe(2000);
    expect(itemsOf(events).at(-1)).toMatchObject({ id: 'tu1', status: 'done' });
    // a tool_result is not a new turn
    expect(state.turn).toBe(0);
  });

  it('tool_result with is_error marks the item error', () => {
    const { state } = run([
      sdk({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }],
        },
      }),
      sdk({
        type: 'user',
        parent_tool_use_id: null,
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 't',
              is_error: true,
              content: 'boom',
            },
          ],
        },
      }),
    ]);
    expect(state.items.get('t')).toMatchObject({
      status: 'error',
      resultText: 'boom',
    });
  });

  it('stream_event text deltas accumulate into one streaming event, cleared on the assistant message', () => {
    const delta = (text: string) =>
      sdk({
        type: 'stream_event',
        parent_tool_use_id: null,
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text },
        },
      });
    const { events, state } = run([
      delta('Hel'),
      delta('lo'),
      sdk({
        type: 'assistant',
        uuid: 'a',
        parent_tool_use_id: null,
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Hello' }],
        },
      }),
    ]);
    const streams = events.filter((e) => e.type === 'streaming');
    expect(streams).toEqual([
      { type: 'streaming', text: 'Hel' },
      { type: 'streaming', text: 'Hello' },
      { type: 'streaming', text: '' },
    ]);
    expect(state.streaming).toBe('');
  });

  it('result message emits turnEnd with costUsd and the union of tool paths for that turn', () => {
    const { events } = run(
      [
        sdk({
          type: 'user',
          parent_tool_use_id: null,
          message: { role: 'user', content: 'edit' },
        }),
        sdk({
          type: 'assistant',
          parent_tool_use_id: null,
          message: {
            role: 'assistant',
            content: [
              {
                type: 'tool_use',
                id: 'w',
                name: 'Write',
                input: { file_path: 'src/a.ts' },
              },
              {
                type: 'tool_use',
                id: 'e',
                name: 'Edit',
                input: { file_path: '/abs/b.ts' },
              },
              {
                type: 'tool_use',
                id: 'w2',
                name: 'Write',
                input: { file_path: 'src/a.ts' },
              },
            ],
          },
        }),
        sdk({
          type: 'assistant',
          uuid: 'last',
          parent_tool_use_id: null,
          message: {
            role: 'assistant',
            content: [
              {
                type: 'text',
                text: 'Fixed it. Tests pass. More detail follows here.',
              },
            ],
          },
        }),
        sdk({
          type: 'result',
          subtype: 'success',
          total_cost_usd: 0.42,
          is_error: false,
        }),
      ],
      { ...initialAdapterState(), cwd: '/proj' },
    );
    const end = itemsOf(events).at(-1);
    expect(end).toEqual({
      kind: 'turnEnd',
      id: 'turnEnd-1',
      turn: 1,
      costUsd: 0.42,
      paths: ['/proj/src/a.ts', '/abs/b.ts'],
    });
  });

  it('rate_limit_event five_hour maps to fiveHourPct; seven_day to weekPct', () => {
    const rl = (
      rateLimitType: string,
      utilization: number,
      resetsAt?: number,
    ) =>
      sdk({
        type: 'rate_limit_event',
        rate_limit_info: {
          status: 'allowed',
          rateLimitType,
          utilization,
          resetsAt,
        },
      });
    const a = run([rl('five_hour', 0.37, 1000)]).events;
    expect(a).toEqual([
      { type: 'usage', usage: { fiveHourPct: 37, fiveHourResetsAt: 1000 } },
    ]);
    const b = run([rl('seven_day', 62)]).events;
    expect(b).toEqual([{ type: 'usage', usage: { weekPct: 62 } }]);
    // Each window keeps its own reset time.
    expect(run([rl('seven_day', 0.5, 2000)]).events).toEqual([
      { type: 'usage', usage: { weekPct: 50, weekResetsAt: 2000 } },
    ]);
    const c = run([rl('five_hour', 1)]).events;
    expect(c).toEqual([{ type: 'usage', usage: { fiveHourPct: 100 } }]);
  });

  it('ignores unknown types and tolerates malformed known types without throwing', () => {
    const msgs = [
      sdk({ type: 'totally_new_thing' }),
      sdk({ type: 'assistant', message: null }),
      sdk({
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use' }, 5, { type: 'text', text: 7 }],
        },
      }),
      sdk({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'nope' }] },
      }),
      sdk({ type: 'rate_limit_event' }),
      sdk({ type: 'stream_event', event: null }),
      sdk({ type: 'result' }),
      sdk({ type: 'system', subtype: 'init' }),
    ];
    expect(() => run(msgs)).not.toThrow();
  });
});

describe('reduceSdkMessage injected and subagent records', () => {
  const tool = sdk({
    type: 'assistant',
    parent_tool_use_id: null,
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }],
    },
  });
  it('skips user item and turn bump for isSynthetic and non-human origin, still applies tool_result', () => {
    const user = (extra: Record<string, unknown>, content: unknown) =>
      sdk({
        type: 'user',
        parent_tool_use_id: null,
        message: { role: 'user', content },
        ...extra,
      });
    const { state, events } = run([
      tool,
      user({ isSynthetic: true }, 'injected'),
      user({ origin: { kind: 'channel', server: 'x' } }, 'from channel'),
      user({ origin: { kind: 'peer', from: 'p' } }, [
        { type: 'text', text: 'peer' },
        { type: 'tool_result', tool_use_id: 't', content: 'ok' },
      ]),
    ]);
    expect(state.turn).toBe(0);
    expect(itemsOf(events).some((i) => i.kind === 'user')).toBe(false);
    expect(state.items.get('t')).toMatchObject({
      status: 'done',
      resultText: 'ok',
    });
    const human = run([
      user({ origin: { kind: 'human' } }, 'real'),
      user({}, 'also real'),
    ]);
    expect(human.state.turn).toBe(2);
  });

  it('skips records with a non-null parent_agent_id', () => {
    const { state } = run([
      sdk({
        type: 'user',
        parent_agent_id: 'ag',
        parent_tool_use_id: null,
        message: { role: 'user', content: 'sub' },
      }),
      sdk({
        type: 'assistant',
        parent_agent_id: 'ag',
        parent_tool_use_id: null,
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'sub' }],
        },
      }),
    ]);
    expect(state.items.size).toBe(0);
    expect(state.turn).toBe(0);
  });
});

describe('expected items for a hand-written sequence', () => {
  it('produces the exact items', () => {
    const { state } = run(
      [
        sdk({
          type: 'user',
          uuid: 'u1',
          parent_tool_use_id: null,
          message: { role: 'user', content: 'fix it' },
        }),
        sdk({
          type: 'assistant',
          uuid: 'a1',
          parent_tool_use_id: null,
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'On it. Editing now.' }],
          },
        }),
        sdk({
          type: 'assistant',
          uuid: 'a2',
          parent_tool_use_id: null,
          message: {
            role: 'assistant',
            content: [
              {
                type: 'tool_use',
                id: 'tu',
                name: 'Edit',
                input: { file_path: 'x.ts' },
              },
            ],
          },
        }),
        sdk({
          type: 'user',
          uuid: 'u2',
          parent_tool_use_id: null,
          message: {
            role: 'user',
            content: [
              { type: 'tool_result', tool_use_id: 'tu', content: 'edited' },
            ],
          },
        }),
        sdk({ type: 'result', subtype: 'success', total_cost_usd: 0.1 }),
      ],
      { ...initialAdapterState(), cwd: '/r' },
    );
    expect([...state.items.values()]).toEqual([
      { kind: 'user', id: 'u1', turn: 1, text: 'fix it' },
      { kind: 'assistant', id: 'a1', turn: 1, text: 'On it. Editing now.' },
      {
        kind: 'tool',
        id: 'tu',
        turn: 1,
        name: 'Edit',
        input: { file_path: 'x.ts' },
        status: 'done',
        resultText: 'edited',
        paths: ['/r/x.ts'],
      },
      {
        kind: 'turnEnd',
        id: 'turnEnd-1',
        turn: 1,
        costUsd: 0.1,
        paths: ['/r/x.ts'],
      },
    ]);
  });
});

describe('pathsFromToolInput', () => {
  it('reads file_path / notebook_path and resolves relative paths against cwd', () => {
    expect(pathsFromToolInput('Write', { file_path: '/a/b.ts' }, '/p')).toEqual(
      ['/a/b.ts'],
    );
    expect(pathsFromToolInput('Edit', { file_path: 'src/x.ts' }, '/p')).toEqual(
      ['/p/src/x.ts'],
    );
    expect(
      pathsFromToolInput('MultiEdit', { file_path: './y.ts' }, '/p'),
    ).toEqual(['/p/y.ts']);
    expect(
      pathsFromToolInput(
        'NotebookEdit',
        { notebook_path: '../n.ipynb' },
        '/p/q',
      ),
    ).toEqual(['/p/n.ipynb']);
  });
  it('returns [] for Bash, Read and missing paths', () => {
    expect(
      pathsFromToolInput('Bash', { command: 'rm x', file_path: '/z' }, '/p'),
    ).toEqual([]);
    expect(pathsFromToolInput('Read', { file_path: '/z' }, '/p')).toEqual([]);
    expect(pathsFromToolInput('Write', {}, '/p')).toEqual([]);
  });
  it('pathsFromToolInput reads path for mcp__ugly_assets__generate_image', () => {
    expect(
      pathsFromToolInput(
        'mcp__ugly_assets__generate_image',
        { path: 'assets/logo.png', prompt: 'a fox' },
        '/p',
      ),
    ).toEqual(['/p/assets/logo.png']);
    // A bare name lands in the asset folder, wherever that is: no placeholder path.
    expect(
      pathsFromToolInput(
        'mcp__ugly_assets__generate_image',
        { path: 'hero.png', prompt: 'a fox' },
        '/p',
      ),
    ).toEqual([]);
    for (const t of [
      'edit_image',
      'generate_3d_model',
      'generate_sound',
      'generate_music',
    ])
      expect(
        pathsFromToolInput(`mcp__ugly_assets__${t}`, { path: '/p/a' }, '/p'),
      ).toEqual(['/p/a']);
    expect(
      pathsFromToolInput(
        'mcp__ugly_assets__convert_media',
        { input: '/p/a.wav', output: 'out/b.mp3' },
        '/p',
      ),
    ).toEqual(['/p/out/b.mp3']);
    // Another server's tool of the same name is not ours.
    expect(
      pathsFromToolInput('mcp__other__generate_image', { path: 'x' }, '/p'),
    ).toEqual([]);
  });
});

describe('asset tool results', () => {
  const use = (id: string, path: string) =>
    sdk({
      type: 'assistant',
      parent_tool_use_id: null,
      message: {
        content: [
          {
            type: 'tool_use',
            id,
            name: 'mcp__ugly_assets__generate_image',
            input: { path, prompt: 'a fox' },
          },
        ],
      },
    });
  const result = (id: string, content: unknown, isError = false) =>
    sdk({
      type: 'user',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: id,
            content,
            ...(isError ? { is_error: true } : {}),
          },
        ],
      },
    });
  const start = { ...initialAdapterState(), cwd: '/p' };
  const pathsOf = (s: AdapterState, id: string) => {
    const it = s.items.get(id);
    return it?.kind === 'tool' ? it.paths : undefined;
  };

  it('the written path from the tool result replaces the requested one', () => {
    const body = JSON.stringify({
      path: '/p/client/public/assets/hero-2.jpg',
      costUsd: 0.4,
      estimated: true,
      provider: 'ugly.bot imageGen seedream',
    });
    const r = run(
      [use('g1', 'hero.png'), result('g1', [{ type: 'text', text: body }])],
      start,
    );
    expect(pathsOf(r.state, 'g1')).toEqual([
      '/p/client/public/assets/hero-2.jpg',
    ]);
    const end = run(
      [sdk({ type: 'result', subtype: 'success', is_error: false })],
      r.state,
    );
    expect(itemsOf(end.events).at(-1)).toMatchObject({
      kind: 'turnEnd',
      paths: ['/p/client/public/assets/hero-2.jpg'],
    });
  });

  it('a running call keeps the requested path as a placeholder; a refusal or junk result has none', () => {
    const r = run([use('g1', 'img/a.png')], start);
    expect(pathsOf(r.state, 'g1')).toEqual(['/p/img/a.png']);
    const refused = run(
      [result('g1', [{ type: 'text', text: 'Not generated: no.' }], true)],
      r.state,
    );
    expect(pathsOf(refused.state, 'g1')).toEqual([]);
    const junk = run([use('g2', 'img/b.png'), result('g2', 'not json')], start);
    expect(pathsOf(junk.state, 'g2')).toEqual([]);
  });

  it('another tool result keeps its input-derived paths', () => {
    const r = run(
      [
        sdk({
          type: 'assistant',
          parent_tool_use_id: null,
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'w1',
                name: 'Write',
                input: { file_path: 'x.ts', content: '' },
              },
            ],
          },
        }),
        result('w1', 'ok'),
      ],
      start,
    );
    expect(pathsOf(r.state, 'w1')).toEqual(['/p/x.ts']);
  });
});

describe('itemsFromHistory', () => {
  it.each(['shop-click.jsonl', 'bash-status.jsonl'])(
    'reproduces the same items as replaying live messages (%s)',
    (name) => {
      const records = fixture(name);
      const history = itemsFromHistory(records);
      const live = run(
        records.map((r) =>
          sdk({
            type: r.type,
            uuid: r.uuid,
            message: r.message,
            parent_tool_use_id: null,
          }),
        ),
      );
      expect(history.items).toEqual([...live.state.items.values()]);
      expect(history.turn).toBe(live.state.turn);
      expect(
        history.items.some((i) => i.kind === 'tool' && i.status === 'done'),
      ).toBe(true);
      expect(history.items.length).toBeGreaterThan(2);
    },
  );

  it('numbers a turn Claude started after a notice while idle like the live proxy (n+1)', () => {
    const base = {
      session_id: 's',
      parent_tool_use_id: null,
      parent_agent_id: null,
    };
    const note = (id: string) =>
      `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n<summary>Agent "D" finished</summary>\n</task-notification>`;
    const msgs = [
      {
        ...base,
        type: 'user',
        uuid: 'u1',
        message: { role: 'user', content: 'go' },
      },
      {
        ...base,
        type: 'assistant',
        uuid: 'a1',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'toolu_1',
              name: 'Agent',
              input: { description: 'D', prompt: 'P', run_in_background: true },
            },
          ],
        },
      },
      {
        ...base,
        type: 'user',
        uuid: 'r1',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_1',
              content: [
                {
                  type: 'text',
                  text: 'Async agent launched successfully.\nagentId: a2d (internal)',
                },
              ],
            },
          ],
        },
      },
      // A notice mid-turn (a tool is still open) stays in the turn.
      {
        ...base,
        type: 'assistant',
        uuid: 'a1b',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'toolu_2',
              name: 'Bash',
              input: { command: 'ls' },
            },
          ],
        },
      },
      {
        ...base,
        type: 'user',
        uuid: 'n0',
        message: { role: 'user', content: note('other') },
      },
      {
        ...base,
        type: 'user',
        uuid: 'r2',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'toolu_2', content: 'x' },
          ],
        },
      },
      {
        ...base,
        type: 'assistant',
        uuid: 'a1c',
        message: {
          content: [{ type: 'text', text: 'Waiting for the agent.' }],
        },
      },
      // Idle: the notice arrives and Claude answers on its own.
      {
        ...base,
        type: 'user',
        uuid: 'n1',
        message: { role: 'user', content: note('a2d') },
      },
      {
        ...base,
        type: 'assistant',
        uuid: 'a2',
        message: { content: [{ type: 'text', text: 'the agent finished' }] },
      },
      {
        ...base,
        type: 'user',
        uuid: 'u2',
        message: { role: 'user', content: 'next' },
      },
    ] as unknown as SessionMessage[];
    const h = itemsFromHistory(msgs);
    const turnOf = (id: string) => h.items.find((i) => i.id === id)?.turn;
    expect(turnOf('a1c')).toBe(1);
    expect(turnOf('a2')).toBe(2);
    expect(turnOf('u2')).toBe(3);
    expect(h.turn).toBe(3);
  });

  it('resolves relative tool paths against the cwd argument', () => {
    const { items } = itemsFromHistory(
      [
        {
          type: 'assistant',
          uuid: 'a',
          session_id: 's',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'w',
                name: 'Write',
                input: { file_path: 'src/n.ts' },
              },
            ],
          },
          parent_tool_use_id: null,
          parent_agent_id: null,
        },
      ],
      '/proj',
    );
    expect(items[0]).toMatchObject({ paths: ['/proj/src/n.ts'] });
  });

  it('skips system records and subagent records', () => {
    const { items } = itemsFromHistory([
      {
        type: 'system',
        uuid: 'x',
        session_id: 's',
        message: { content: 'x' },
        parent_tool_use_id: null,
        parent_agent_id: null,
      },
      {
        type: 'user',
        uuid: 'u',
        session_id: 's',
        message: { role: 'user', content: 'hey' },
        parent_tool_use_id: null,
        parent_agent_id: null,
      },
      {
        type: 'assistant',
        uuid: 'sub',
        session_id: 's',
        message: { content: [{ type: 'text', text: 'sub' }] },
        parent_tool_use_id: 'tx',
        parent_agent_id: null,
      },
      {
        type: 'assistant',
        uuid: 'ag',
        session_id: 's',
        message: { content: [{ type: 'text', text: 'agent' }] },
        parent_tool_use_id: null,
        parent_agent_id: 'A1',
      },
    ]);
    expect(items.map((i) => i.id)).toEqual(['u']);
  });
});

describe('records that are not the user typing', () => {
  const rec = (extra: Record<string, unknown>, text: string) =>
    ({
      type: 'user',
      uuid: 'r-' + text,
      session_id: 's',
      parent_tool_use_id: null,
      parent_agent_id: null,
      message: { role: 'user', content: text },
      ...extra,
    }) as unknown as SessionMessage;
  it('isMeta, compaction summaries and transcript-only records make no bubble and no turn', () => {
    const h = itemsFromHistory([
      rec({}, 'real question'),
      rec({ isMeta: true }, '<local-command-caveat>x</local-command-caveat>'),
      rec(
        { isCompactSummary: true },
        'This session is being continued from a previous conversation...',
      ),
      rec({ isVisibleInTranscriptOnly: true }, 'summary text'),
      rec({}, 'second question'),
    ]);
    expect(
      h.items
        .filter((i) => i.kind === 'user')
        .map((i) => i.kind === 'user' && i.text),
    ).toEqual(['real question', 'second question']);
    expect(h.turn).toBe(2);
  });
});

describe('slash-command records', () => {
  const MODEL_CMD =
    '<command-name>/model</command-name>\n            <command-message>model</command-message>\n            <command-args></command-args>';
  const STDOUT =
    '<local-command-stdout>Set model to opus</local-command-stdout>';
  const rec = (uuid: string, text: string) =>
    ({
      type: 'user',
      uuid,
      session_id: 's',
      parent_tool_use_id: null,
      parent_agent_id: null,
      message: { role: 'user', content: text },
    }) as unknown as SessionMessage;

  // Live, the app sent "/model opus" as its own turn (with a snapshot); the transcript
  // keeps only the CLI's tag records. Reopen must number turns the same way.
  it('on reopen a /model record is the one turn it was live, shown as typed; its output is hidden', () => {
    const h = itemsFromHistory([
      rec('u1', 'first'),
      rec(
        'c1',
        '<command-name>/model</command-name>\n            <command-message>model</command-message>\n            <command-args>opus</command-args>',
      ),
      rec('c2', STDOUT),
      rec('u2', 'second'),
    ]);
    expect(
      h.items
        .filter((i) => i.kind === 'user')
        .map((i) => (i.kind === 'user' ? [i.id, i.turn, i.text] : [])),
    ).toEqual([
      ['u1', 1, 'first'],
      ['c1', 2, '/model opus'],
      ['u2', 3, 'second'],
    ]);
    expect(h.turn).toBe(3);
  });

  it('a live /model record and its output are neither turns nor bubbles', () => {
    const { state, events } = run([
      sdk({
        type: 'user',
        message: { role: 'user', content: 'first' },
        parent_tool_use_id: null,
      }),
      sdk({
        type: 'user',
        message: { role: 'user', content: MODEL_CMD },
        parent_tool_use_id: null,
      }),
      sdk({
        type: 'user',
        message: { role: 'user', content: STDOUT },
        parent_tool_use_id: null,
      }),
    ]);
    expect(itemsOf(events).filter((i) => i.kind === 'user')).toHaveLength(1);
    expect(state.turn).toBe(1);
  });
});

describe('injected user records', () => {
  it('skips a compaction summary even without its flags, and is_meta history records', () => {
    const msgs = [
      {
        type: 'user',
        uuid: 'c1',
        message: {
          role: 'user',
          content:
            '<artifact-content-authored-by-others/>\nThe summarized conversation included Artifact content.',
        },
      },
      {
        type: 'user',
        uuid: 'm1',
        is_meta: true,
        message: { role: 'user', content: 'Base text from a skill' },
      },
      {
        type: 'user',
        uuid: 'u1',
        message: { role: 'user', content: 'check feedback' },
      },
    ].map((r) => ({
      ...r,
      session_id: 's',
      parent_tool_use_id: null,
      parent_agent_id: null,
    })) as unknown as SessionMessage[];
    const { items, turn } = itemsFromHistory(msgs);
    expect(items.map((i) => (i.kind === 'user' ? i.text : i.kind))).toEqual([
      'check feedback',
    ]);
    expect(turn).toBe(1);
  });
});

describe('turnEndsFromHistory', () => {
  const u = (id: string, turn: number): ChatItem => ({
    kind: 'user',
    id,
    turn,
    text: 'q',
  });
  const a = (id: string, turn: number, text: string): ChatItem => ({
    kind: 'assistant',
    id,
    turn,
    text,
  });

  it("adds a row after the turn's last item", () => {
    const items = [
      u('u1', 1),
      a('a1', 1, 'First. Second. Third.'),
      u('u2', 2),
      a('a2', 2, 'Other.'),
    ];
    const out = turnEndsFromHistory(items, [{ turn: 1, paths: ['/w/x'] }]);
    expect(out.map((i) => i.id)).toEqual(['u1', 'a1', 'turnEnd-1', 'u2', 'a2']);
    expect(out[2]).toEqual({
      kind: 'turnEnd',
      id: 'turnEnd-1',
      turn: 1,
      paths: ['/w/x'],
    });
  });

  it('skips a turn with no items and a turn that already has a row', () => {
    const items: ChatItem[] = [
      u('u1', 1),
      a('a1', 1, 'Done.'),
      {
        kind: 'turnEnd',
        id: 'turnEnd-1',
        turn: 1,
        paths: [],
      },
    ];
    const out = turnEndsFromHistory(items, [
      { turn: 1, paths: ['/w/x'] },
      { turn: 7, paths: [] },
    ]);
    expect(out).toEqual(items);
  });
});

it('retains Claude media, citations, and tool references on the same tool and avoids hidden blocks', () => {
  const { state } = run([
    sdk({
      type: 'assistant',
      uuid: 'answer',
      parent_tool_use_id: null,
      message: {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: 'See report',
            citations: [{ url: 'https://example.org/source', title: 'Source' }],
          },
          { type: 'thinking', thinking: 'hidden' },
          {
            type: 'tool_use',
            id: 'request',
            name: 'fetch',
            input: { token: 'secret' },
          },
        ],
      },
    }),
    sdk({
      type: 'user',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'request',
            content: [
              {
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: 'image/png',
                  data: 'YWJjZA==',
                },
              },
              { type: 'tool_reference', tool_name: 'read_file' },
            ],
          },
        ],
      },
    }),
  ]);
  expect(state.items.get('answer')).toMatchObject({
    blocks: [{ href: 'https://example.org/source' }],
  });
  expect(state.items.get('request')).toMatchObject({
    status: 'done',
    blocks: [{ kind: 'image' }, { text: 'read_file' }],
  });
  expect(JSON.stringify([...state.items.values()])).not.toMatch(
    /hidden|YWJjZA==|secret/,
  );
});

it('shows a sanitized failure, local output and structured result without duplicating the final answer', () => {
  const { state } = run([
    sdk({
      type: 'system',
      subtype: 'local_command_output',
      content: 'local info',
    }),
    sdk({
      type: 'result',
      subtype: 'error_max_turns',
      is_error: true,
      errors: ['failure token=private-test-value'],
      permission_denials: [{ tool_name: 'Bash' }],
    }),
  ]);
  const text = JSON.stringify([...state.items.values()]);
  expect(text).toContain('max turns');
  expect(text).toContain('Permission denied');
  expect(text).toContain('local info');
  expect(text).not.toContain('private-test-value');
  const next = run([
    sdk({
      type: 'result',
      subtype: 'success',
      structured_output: { count: 37 },
    }),
  ]);
  expect(JSON.stringify([...next.state.items.values()])).toContain('37');
});

it('reconciles foreground and separate background task notifications', () => {
  const active = {
    task_id: 'test',
    description: 'Check receipts',
    task_type: 'local_agent',
  };
  const live = run([
    sdk({
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: [active, { ...active, task_id: 'idle', ambient: true }],
    }),
  ]);
  expect([...live.state.items.values()]).toMatchObject([
    { taskId: 'test', status: 'running' },
  ]);
  const ended = run(
    [sdk({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })],
    live.state,
  );
  expect([...ended.state.items.values()]).toMatchObject([
    { taskId: 'test', status: 'done' },
  ]);
});
