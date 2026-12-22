import { describe, expect, it, vi } from 'vitest';
import {
  createPageRelay,
  LostReply,
  type RelayIo,
} from '../../../client/harness/remote/remoteClient';
import { openRemoteProxy } from '../../../client/harness/remote/remoteProxy';
import {
  MALFORMED_REPLY,
  remoteChangesSource,
  remoteReviewQuery,
  remoteFileSource,
  remoteFolderSource,
  startNewRemoteSession,
} from '../../../client/harness/remote/remoteSources';

vi.mock('ugly-app/native', () => ({ native: {}, taskEntryUrl: () => '' }));

const C = 'mbp-abcd1234';
const S = 'sess-1';

interface Sent {
  method: string;
  sessionId?: string;
  payload?: unknown;
}

/** A page relay whose computer answers each call with `answer(method, payload)`. */
function setup(
  answer: (
    method: string,
    payload: unknown,
  ) => { ok: true; result: unknown } | { ok: false; error: string },
) {
  let n = 0;
  let push: (d: unknown) => void = () => undefined;
  const sent: Sent[] = [];
  const io: RelayIo = {
    post: vi.fn(async (_name: string, input: unknown) => {
      const i = input as Record<string, unknown>;
      const method = String(i['method']);
      sent.push({
        method,
        ...(i['sessionId'] !== undefined
          ? { sessionId: String(i['sessionId']) }
          : {}),
        ...(i['payload'] !== undefined ? { payload: i['payload'] } : {}),
      });
      const r = answer(method, i['payload']);
      queueMicrotask(() => {
        push({
          r: 'ugly-code/1',
          kind: 'reply',
          computerId: C,
          callId: i['callId'],
          viewerId: i['viewerId'],
          ...r,
        });
      });
      return { delivered: 1 };
    }),
    subscribe: (cb) => {
      push = cb;
      return () => undefined;
    },
    newId: () => `id-0000-${String(++n).padStart(4, '0')}`,
  };
  return { relay: createPageRelay(io), sent };
}

it('retries a lost directory reply once after the desktop reconnects', async () => {
  vi.useFakeTimers();
  try {
    const { relay } = setup(() => ({ ok: true, result: [] }));
    const call = vi.spyOn(relay, 'call').mockRejectedValueOnce(new LostReply());
    const result = remoteFileSource(relay, C, S).tree('/w', '/w');
    await vi.advanceTimersByTimeAsync(1500);
    expect(await result).toEqual([]);
    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[0].slice(0, 3)).toEqual(
      call.mock.calls[1].slice(0, 3),
    );
  } finally {
    vi.useRealTimers();
  }
});

const ok = (result: unknown) => ({ ok: true as const, result });

describe('remoteFolderSource', () => {
  it('asks the computer for the picker start, folders and repos', async () => {
    const h = setup((m) => {
      if (m === 'pickerStart') return ok({ home: '/Users/me', start: '/w' });
      if (m === 'listDir')
        return ok({
          path: '/w',
          parent: '/',
          isRepo: false,
          entries: [{ name: 'app', isDir: true, isRepo: true }],
        });
      return ok({ repos: [], scannedAt: 5, refreshing: false });
    });
    const f = remoteFolderSource(h.relay, C);
    await expect(f.pickerStart()).resolves.toEqual({
      home: '/Users/me',
      start: '/w',
    });
    await expect(f.listDir('/w')).resolves.toMatchObject({ path: '/w' });
    await expect(f.findRepos(true)).resolves.toEqual({
      repos: [],
      scannedAt: 5,
      refreshing: false,
    });
    await expect(f.setLastFolder('/w')).resolves.toBeUndefined();
    expect(h.sent).toEqual([
      { method: 'pickerStart' },
      { method: 'listDir', payload: { path: '/w' } },
      { method: 'findRepos', payload: { refresh: true } },
    ]);
  });

  it('a listing error from the computer throws its message', async () => {
    const h = setup(() => ok({ error: 'That folder does not exist.' }));
    await expect(remoteFolderSource(h.relay, C).listDir('/x')).rejects.toThrow(
      'That folder does not exist.',
    );
  });

  it('a malformed reply throws', async () => {
    const h = setup(() => ok({ home: 3 }));
    await expect(remoteFolderSource(h.relay, C).pickerStart()).rejects.toThrow(
      MALFORMED_REPLY,
    );
    expect(MALFORMED_REPLY).toBe('Your computer sent a malformed reply.');
  });
});

describe('startNewRemoteSession', () => {
  it('starts a session in the folder and returns its id', async () => {
    const h = setup(() => ok({ sessionId: 'new-sess-9' }));
    await expect(startNewRemoteSession(h.relay, C, '/w/app')).resolves.toEqual({
      sessionId: 'new-sess-9',
      harness: 'claude',
    });
    // A Claude start sends what an older computer understands: no harness.
    expect(h.sent).toEqual([
      { method: 'newSession', payload: { cwd: '/w/app' } },
    ]);
  });

  it('a Codex start names the harness and returns the thread id', async () => {
    const h = setup(() => ok({ sessionId: 'thread-7', harness: 'codex' }));
    await expect(
      startNewRemoteSession(h.relay, C, '/w/app', 'codex'),
    ).resolves.toEqual({ sessionId: 'thread-7', harness: 'codex' });
    expect(h.sent).toEqual([
      { method: 'newSession', payload: { cwd: '/w/app', harness: 'codex' } },
    ]);
  });

  it('a malformed reply throws', async () => {
    const h = setup(() => ok({ sessionId: '../etc' }));
    await expect(startNewRemoteSession(h.relay, C, '/w')).rejects.toThrow(
      MALFORMED_REPLY,
    );
  });
});

it('asks the host to discover projects and joins historical file frames by offset', async () => {
  const replies = [
    { kind: 'projects', projects: [] },
    { kind: 'blob', text: 'start', more: true },
    { kind: 'blob', text: ' end' },
  ];
  const h = setup(() => ok(replies.shift()));
  const query = remoteReviewQuery(h.relay, C, S);
  await query({
    kind: 'projects',
    cwd: '/w',
    roots: ['/w/app'],
    sessionId: S,
    written: [],
  });
  expect(h.sent[0]).toEqual({
    method: 'codeReview',
    sessionId: S,
    payload: { kind: 'projects' },
  });
  const blob = {
    kind: 'blob' as const,
    cwd: '/w/app',
    path: 'file.ts',
    sha: 'a'.repeat(40),
  };
  expect(await query(blob)).toEqual({ kind: 'blob', text: 'start end' });
  expect(h.sent[2].payload).toEqual({ ...blob, offset: 5 });
});

describe('remoteChangesSource', () => {
  it('calls each method on the session and parses the reply', async () => {
    const h = setup((m) => {
      switch (m) {
        case 'turns':
          return ok([1, 2]);
        case 'diff':
          return ok({ diff: 'diff --git a/x b/x', truncated: true });
        case 'commits':
          return ok([
            { sha: 'abc1', subject: 'Fix', author: 'Me', date: '2026-12-01' },
          ]);
        case 'repos':
          return ok({ kind: 'single', root: '/w/app' });
        default:
          return ok({ ok: true, out: '[main abc1] Fix' });
      }
    });
    const c = remoteChangesSource(h.relay, C, S);
    await expect(c.turns('/w/app')).resolves.toEqual([1, 2]);
    await expect(c.diff('/w/app', { kind: 'session' })).resolves.toEqual({
      diff: 'diff --git a/x b/x',
      truncated: true,
      committed: [],
    });
    await expect(c.commits('/w/app')).resolves.toHaveLength(1);
    await expect(c.repos('/w/app', ['/w/app/a.ts'])).resolves.toEqual({
      kind: 'single',
      root: '/w/app',
    });
    await expect(c.commit('/w/app', ['a.ts'], 'Fix')).resolves.toEqual({
      ok: true,
      out: '[main abc1] Fix',
    });
    expect(h.sent).toEqual([
      { method: 'turns', sessionId: S },
      {
        method: 'diff',
        sessionId: S,
        payload: { root: '/w/app', scope: { kind: 'session' } },
      },
      { method: 'commits', sessionId: S, payload: { root: '/w/app' } },
      { method: 'repos', sessionId: S, payload: { paths: ['/w/app/a.ts'] } },
      {
        method: 'commit',
        sessionId: S,
        payload: { root: '/w/app', paths: ['a.ts'], message: 'Fix' },
      },
    ]);
  });

  it('a diff without truncated reads as not truncated', async () => {
    const h = setup(() => ok({ diff: null }));
    await expect(
      remoteChangesSource(h.relay, C, S).diff('/w', { kind: 'lastTurn' }),
    ).resolves.toEqual({ diff: null, truncated: false, committed: [] });
  });

  it('a malformed reply throws', async () => {
    const h = setup(() => ok({ diff: 7 }));
    await expect(
      remoteChangesSource(h.relay, C, S).diff('/w', { kind: 'session' }),
    ).rejects.toThrow(MALFORMED_REPLY);
  });

  it('a refused commit comes back as not ok with the computer’s message', async () => {
    const h = setup(() => ({
      ok: false,
      error: 'Wait for Claude to finish before committing.',
    }));
    await expect(
      remoteChangesSource(h.relay, C, S).commit('/w', ['a.ts'], 'm'),
    ).resolves.toEqual({
      ok: false,
      out: 'Wait for Claude to finish before committing.',
    });
  });
});

describe('remoteFileSource', () => {
  it('lists a folder and reads a file of the session', async () => {
    const h = setup((m) =>
      m === 'tree'
        ? ok([{ name: 'a.ts', path: '/w/a.ts', isDir: false }])
        : ok({
            kind: 'text',
            text: 'x',
            mtime: 1,
            editable: true,
            truncated: true,
          }),
    );
    const f = remoteFileSource(h.relay, C, S);
    await expect(f.tree('/w', '/w')).resolves.toEqual([
      { name: 'a.ts', path: '/w/a.ts', isDir: false },
    ]);
    await expect(f.read('/w/a.ts', '/w')).resolves.toEqual({
      kind: 'text',
      text: 'x',
      mtime: 1,
      editable: true,
      truncated: true,
    });
    expect(h.sent).toEqual([
      { method: 'tree', sessionId: S, payload: { dir: '/w' } },
      { method: 'readFile', sessionId: S, payload: { path: '/w/a.ts' } },
    ]);
  });

  it('a malformed reply throws', async () => {
    const h = setup(() => ok({ kind: 'text' }));
    await expect(
      remoteFileSource(h.relay, C, S).read('/w/a.ts', '/w'),
    ).rejects.toThrow(MALFORMED_REPLY);
  });
});

describe('remote proxy undo', () => {
  it('undoTurn, undoPreview, recoveries and restoreRecovery go over the relay', async () => {
    const result = {
      recoveryRef: 'refs/ugly-code/r1',
      restored: ['a.ts'],
      deleted: [],
      skipped: [],
    };
    const h = setup((m) => {
      if (m === 'undoPreview')
        return ok({
          turn: 2,
          files: [
            {
              path: 'a.ts',
              action: 'restore',
              changedLater: false,
              byTurn: true,
            },
          ],
          skipped: [],
        });
      if (m === 'recoveries')
        return ok([
          { ref: 'r1', kind: 'undo', turn: 2, paths: ['a.ts'], at: 1 },
        ]);
      return ok(result);
    });
    const p = openRemoteProxy({
      relay: h.relay,
      computerId: C,
      sessionId: S,
      onGap: () => undefined,
    });
    await expect(p.undoPreview(2)).resolves.toMatchObject({ turn: 2 });
    await expect(p.undoTurn(2)).resolves.toEqual(result);
    await expect(p.recoveries()).resolves.toHaveLength(1);
    await expect(p.restoreRecovery('r1')).resolves.toEqual(result);
    expect(h.sent).toEqual([
      { method: 'undoPreview', sessionId: S, payload: { turn: 2 } },
      { method: 'undoTurn', sessionId: S, payload: { turn: 2 } },
      { method: 'recoveries', sessionId: S },
      { method: 'restoreRecovery', sessionId: S, payload: { ref: 'r1' } },
    ]);
  });

  it('a malformed undo reply throws', async () => {
    const h = setup(() => ok({ restored: 'a.ts' }));
    const p = openRemoteProxy({
      relay: h.relay,
      computerId: C,
      sessionId: S,
      onGap: () => undefined,
    });
    await expect(p.undoTurn(1)).rejects.toThrow(MALFORMED_REPLY);
  });
});
