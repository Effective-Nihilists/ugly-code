import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import { busySessions } from '../../../client/harness/forks/sessionBusy';
import { sessionHistory } from '../../../client/harness/claude/sessionHistory';

const snap = (over: Record<string, unknown> = {}) => ({
  sessionId: 's',
  cwd: '/r',
  harness: 'claude',
  state: 'idle',
  items: [],
  pending: [],
  streamingText: '',
  usage: {},
  slashCommands: [],
  model: '',
  turn: 1,
  queued: [],
  ...over,
});

afterEach(() => {
  vi.useRealTimers();
});

describe('busySessions', () => {
  it('counts working, queued, malformed and silent proxies as busy; idle and stopped ones not', async () => {
    vi.useFakeTimers();
    const answers: Record<string, Record<string, unknown>> = {
      idle: { status: { state: 'idle', pending: 0 }, attach: snap() },
      works: { status: { state: 'running', pending: 0 } },
      queued: {
        status: { state: 'idle', pending: 0 },
        attach: snap({ queued: ['next'] }),
      },
      odd: { status: { state: 'idle', pending: 0 }, attach: { no: 1 } },
    };
    const p = busySessions(
      {
        liveSessions: async () => ['idle', 'works', 'queued', 'odd', 'silent'],
        call: (id, method) =>
          id === 'silent'
            ? new Promise(() => undefined)
            : Promise.resolve(answers[id]?.[method]),
      },
      ['idle', 'works', 'queued', 'odd', 'silent', 'stopped'],
    );
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await p).toEqual(['works', 'queued', 'odd', 'silent']);
  });
});

describe('sessionHistory', () => {
  const msg = {
    type: 'user',
    uuid: 'u',
    session_id: 's',
    message: {},
    parent_tool_use_id: null,
  } as unknown as SessionMessage;

  it('looks in every project when the folder has no transcript of the session', async () => {
    const load = vi.fn(async (_id: string, o?: { dir?: string }) =>
      o?.dir === undefined ? [msg] : [],
    );
    expect(await sessionHistory('s', '/main', load)).toEqual([msg]);
    expect(load.mock.calls).toEqual([['s', { dir: '/main' }], ['s']]);
  });

  it('reads once when the folder has it', async () => {
    const load = vi.fn(async () => [msg]);
    await sessionHistory('s', '/main', load);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
