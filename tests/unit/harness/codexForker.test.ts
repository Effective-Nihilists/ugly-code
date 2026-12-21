// Codex's ConversationForker: turn n is the n-th turn of the thread (paged in
// order with thread/turns/list), the fork
// goes through thread/fork with that turn's id, and the short-lived app server
// is always closed. The app server is a scripted fake; nothing is spawned.
import { describe, expect, it, vi } from 'vitest';

vi.mock('ugly-app/native', () => ({ native: {} }));

import type { AppServer } from '../../../client/harness/codex/appServer';
import { RpcError } from '../../../client/harness/codex/appServer';
import {
  CODEX_FORK_NEEDS_A_TURN,
  TURN_PAGE,
  createCodexForker,
} from '../../../client/harness/forks/codexForker';
import { forkTurnAllowed } from '../../../shared/harness/forks';

interface Call {
  method: string;
  params: unknown;
}

function turn(id: string, status = 'completed') {
  return { id, items: [], status };
}

function fakeServer(o: {
  turns?: { id: string; status: string }[];
  /** Caps every thread/turns/list page (Codex may answer fewer than asked). */
  pageSize?: number;
  failOn?: string;
  forkedId?: string;
}) {
  const calls: Call[] = [];
  const close = vi.fn(async () => undefined);
  const initialize = vi.fn(async () => ({}));
  const answer = (method: string, params: unknown): unknown => {
    calls.push({ method, params });
    if (o.failOn === method) throw new RpcError(-32600, `${method} broke`);
    if (method === 'thread/turns/list') {
      const q = params as { cursor: string | null; limit: number };
      const all = o.turns ?? [];
      const from = q.cursor === null ? 0 : Number(q.cursor);
      const to = from + Math.min(q.limit, o.pageSize ?? q.limit);
      return {
        data: all.slice(from, to),
        nextCursor: to < all.length ? String(to) : null,
        backwardsCursor: null,
      };
    }
    if (method === 'thread/fork')
      return { thread: { id: o.forkedId ?? 'forked-1', turns: [] } };
    if (method === 'thread/name/set') return {};
    throw new Error(`unexpected ${method}`);
  };
  const server = {
    request: vi.fn(async (m: string, p?: unknown) => answer(m, p)),
    call: vi.fn(
      async (
        m: string,
        p: unknown,
        schema: { parse: (v: unknown) => unknown },
      ) => schema.parse(answer(m, p)),
    ),
    initialize,
    close,
  } as unknown as AppServer;
  return { server, calls, close, initialize };
}

function forker(
  srv: ReturnType<typeof fakeServer>,
  cli: string | null = '/opt/codex/bin/codex',
) {
  const start = vi.fn(() => srv.server);
  const f = createCodexForker({
    findCli: async () => cli,
    start,
    env: () => ({ HOME: '/Users/a' }),
  });
  return { f, start };
}

const req = (turnNo: number) => ({
  sourceSessionId: 'src',
  sourceCwd: '/repo/sub',
  turn: turnNo,
  title: 'Try B',
  newCwd: '/home/.ugly-code/forks/t1/sub',
});

describe('codexForker', () => {
  it('forks through the n-th turn of the thread, in the new cwd', async () => {
    const srv = fakeServer({
      turns: [turn('t-a'), turn('t-b'), turn('t-c')],
      forkedId: 'new-thread',
    });
    const { f, start } = forker(srv);
    await expect(f.fork(req(2))).resolves.toEqual({ sessionId: 'new-thread' });
    expect(f.harness).toBe('codex');
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        bin: '/opt/codex/bin/codex',
        cwd: '/repo/sub',
      }),
    );
    expect(srv.initialize).toHaveBeenCalled();
    expect(srv.calls[0]).toEqual({
      method: 'thread/turns/list',
      params: {
        threadId: 'src',
        cursor: null,
        limit: TURN_PAGE,
        sortDirection: 'asc',
        itemsView: 'notLoaded',
      },
    });
    expect(srv.calls[1]).toEqual({
      method: 'thread/fork',
      params: expect.objectContaining({
        threadId: 'src',
        lastTurnId: 't-b',
        cwd: '/home/.ugly-code/forks/t1/sub',
      }),
    });
    expect(srv.calls[2]).toEqual({
      method: 'thread/name/set',
      params: { threadId: 'new-thread', name: 'Try B' },
    });
    expect(srv.close).toHaveBeenCalledTimes(1);
  });

  it('turn 1 is the first turn', async () => {
    const srv = fakeServer({ turns: [turn('first'), turn('second')] });
    await forker(srv).f.fork(req(1));
    expect(srv.calls[1]?.params).toMatchObject({ lastTurnId: 'first' });
  });

  it('pages through turns to reach a later one', async () => {
    const turns = Array.from({ length: 7 }, (_, i) => turn(`t${i + 1}`));
    const srv = fakeServer({ turns, pageSize: 3 });
    await forker(srv).f.fork(req(6));
    const lists = srv.calls.filter((c) => c.method === 'thread/turns/list');
    expect(lists.map((c) => (c.params as { cursor: unknown }).cursor)).toEqual([
      null,
      '3',
    ]);
    expect(
      srv.calls.find((c) => c.method === 'thread/fork')?.params,
    ).toMatchObject({ lastTurnId: 't6' });
  });

  it('a turn past the last page is not found', async () => {
    const turns = Array.from({ length: 4 }, (_, i) => turn(`t${i + 1}`));
    const srv = fakeServer({ turns, pageSize: 2 });
    await expect(forker(srv).f.fork(req(5))).rejects.toThrow(
      'Turn 5 not found',
    );
    expect(srv.close).toHaveBeenCalledTimes(1);
  });

  it('refuses turn 0 without starting Codex', async () => {
    const srv = fakeServer({ turns: [turn('t-a')] });
    const { f, start } = forker(srv);
    await expect(f.fork(req(0))).rejects.toThrow(CODEX_FORK_NEEDS_A_TURN);
    expect(start).not.toHaveBeenCalled();
    expect(forkTurnAllowed('codex', 0)).toBe(false);
    expect(forkTurnAllowed('codex', 1)).toBe(true);
    expect(forkTurnAllowed('claude', 0)).toBe(true);
  });

  it('a missing turn is an error and the server is closed', async () => {
    const srv = fakeServer({ turns: [turn('t-a')] });
    await expect(forker(srv).f.fork(req(3))).rejects.toThrow(
      'Turn 3 not found',
    );
    expect(srv.calls.map((c) => c.method)).toEqual(['thread/turns/list']);
    expect(srv.close).toHaveBeenCalledTimes(1);
  });

  it('a turn still running cannot be forked', async () => {
    const srv = fakeServer({ turns: [turn('t-a', 'inProgress')] });
    await expect(forker(srv).f.fork(req(1))).rejects.toThrow(/still running/);
    expect(srv.close).toHaveBeenCalledTimes(1);
  });

  it('closes the app server when thread/fork fails', async () => {
    const srv = fakeServer({ turns: [turn('t-a')], failOn: 'thread/fork' });
    await expect(forker(srv).f.fork(req(1))).rejects.toThrow(
      'thread/fork broke',
    );
    expect(srv.close).toHaveBeenCalledTimes(1);
  });

  it('a failed rename still returns the fork', async () => {
    const srv = fakeServer({
      turns: [turn('t-a')],
      failOn: 'thread/name/set',
      forkedId: 'kept',
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(forker(srv).f.fork(req(1))).resolves.toEqual({
      sessionId: 'kept',
    });
    warn.mockRestore();
    expect(srv.close).toHaveBeenCalledTimes(1);
  });

  it('refuses a relative CLI path and a missing CLI', async () => {
    const srv = fakeServer({ turns: [turn('t-a')] });
    const rel = forker(srv, 'codex');
    await expect(rel.f.fork(req(1))).rejects.toThrow(/not installed/);
    expect(rel.start).not.toHaveBeenCalled();
    const none = forker(srv, null);
    await expect(none.f.fork(req(1))).rejects.toThrow(/not installed/);
    expect(none.start).not.toHaveBeenCalled();
  });
});
