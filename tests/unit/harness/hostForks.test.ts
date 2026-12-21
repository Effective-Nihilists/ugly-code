import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ForkCompare,
  ForkFile,
  ForkKeepResult,
  ForkRecord,
} from '../../../shared/harness/forks';
import {
  jsonBytes,
  MAX_FRAME_BYTES,
  PHONE_TEXT_MAX,
} from '../../../shared/harness/remote';
import {
  createHostForks,
  fitCompare,
  fitDiff,
  fitFamily,
  fitKeep,
  NOT_FAMILY,
  TURN_RUNNING,
  UNKNOWN_SESSION,
  type ForkBackend,
} from '../../../client/harness/remote/hostForks';

vi.mock('ugly-app/native', () => ({ native: {}, taskEntryUrl: () => '' }));

function rec(over: Partial<ForkRecord>): ForkRecord {
  return {
    forkId: 'f1',
    harness: 'claude',
    sourceSessionId: 'root',
    rootSessionId: 'root',
    sourceTurn: 1,
    repoRoot: '/r',
    sourceCwd: '/r/pkg',
    cwd: '/w/f1/pkg',
    worktree: '/w/f1',
    baseCommit: 'c',
    baseIsTurnEnd: true,
    title: 't',
    createdAt: 1,
    status: 'active',
    ...over,
  };
}

const RECORDS = [
  rec({}),
  rec({ forkId: 'f2', cwd: '/w/f2/pkg', worktree: '/w/f2' }),
  rec({
    forkId: 'g1',
    sourceSessionId: 'other',
    rootSessionId: 'other',
    cwd: '/w/g1',
    worktree: '/w/g1',
  }),
];

const file = (path: string): ForkFile => ({
  path,
  abs: `/r/${path}`,
  added: 1,
  removed: 0,
  kind: 'modified',
});
const compared = (n = 1): ForkCompare => {
  const side = (id: string, prefix: string): ForkCompare['a'] => ({
    sessionId: id,
    title: id,
    cwd: '/r',
    status: 'active',
    summary: '',
    files: Array.from({ length: n }, (_, i) =>
      file(`${prefix}/some/long/folder/name/file-${String(i)}.ts`),
    ),
    added: n,
    removed: 0,
  });
  return { a: side('root', 'a'), b: side('f1', 'b'), baseCommit: 'c' };
};
const KEPT: ForkKeepResult = {
  ok: true,
  recoveryRef: 'refs/x',
  written: ['a'],
  deleted: [],
  skipped: [],
};

function setup(
  o: {
    live?: string[];
    status?: Record<string, unknown>;
    running?: string[];
    snap?: Record<string, unknown>;
    cwds?: Record<string, string>;
    harness?: 'claude' | 'codex';
  } = {},
) {
  const forks = {
    records: vi.fn(async () => RECORDS),
    create: vi.fn(async () => ({ ok: true as const, record: rec({}) })),
    compare: vi.fn(async () => compared()),
    diff: vi.fn(async () => ({ text: 'd', truncated: false })),
    keep: vi.fn(async () => KEPT),
    seen: vi.fn(async () => ({ since: 5, seen: { f1: 7, unrelated: 8 } })),
    markSeen: vi.fn(async () => undefined),
  } satisfies ForkBackend;
  const cwds = o.cwds ?? { root: '/r/pkg', other: '/o' };
  const run = createHostForks({
    forks,
    tasks: {
      liveSessions: async () => o.live ?? [],
      call: async (id, method) => {
        if (method === 'attach')
          return {
            sessionId: id,
            cwd: '/r',
            harness: o.harness ?? 'claude',
            state: 'idle',
            items: [],
            pending: [],
            streamingText: '',
            usage: {},
            slashCommands: [],
            model: '',
            turn: 2,
            queued: [],
            ...o.snap,
          };
        const s = o.status?.[id];
        // Hung, not failed: the task never answers.
        if (s === 'hang') return new Promise<never>(() => undefined);
        return s ?? { state: 'idle', pending: 0 };
      },
      harnessOf: () => o.harness,
    },
    sessionCwd: async (id) => cwds[id] ?? null,
    sessionRunning: async (id) =>
      o.status?.[id] === 'hang'
        ? new Promise<never>(() => undefined)
        : (o.running ?? []).includes(id),
    readable: async (path, cwd) => path.startsWith(`${cwd}/`),
    now: () => 1000,
  });
  return { run, forks };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('host forks: a phone names sessions, never folders', () => {
  it('refuses a pair from different families, an unknown session and a session against itself', async () => {
    const { run, forks } = setup();
    for (const method of ['forkCompare', 'forkDiff', 'forkKeep'] as const) {
      for (const [first, other] of [
        ['f1', 'g1'],
        ['root', 'g1'],
        ['root', 'other'],
        ['f1', 'nobody'],
        ['nobody', 'f1'],
        ['f1', 'f1'],
      ] as const)
        await expect(run(method, first, { other })).rejects.toThrow(NOT_FAMILY);
      await expect(run(method, 'f1', { other: '../x' })).rejects.toThrow(
        `Bad ${method} request`,
      );
    }
    expect(forks.compare).not.toHaveBeenCalled();
    expect(forks.diff).not.toHaveBeenCalled();
    expect(forks.keep).not.toHaveBeenCalled();
  });

  it('ignores every cwd and live list the phone sends', async () => {
    const { run, forks } = setup({
      live: ['f1'],
      status: { f1: { state: 'running', pending: 0 } },
    });
    const evil = {
      cwd: '/etc',
      a: { sessionId: 'root', cwd: '/etc' },
      b: { sessionId: 'f1', cwd: '/etc' },
      keep: { sessionId: 'root', cwd: '/etc' },
      live: [],
    };
    const a = { sessionId: 'root', cwd: '/r/pkg' };
    const b = { sessionId: 'f1', cwd: '/w/f1/pkg' };
    await run('forkCompare', 'root', { ...evil, other: 'f1' });
    expect(forks.compare).toHaveBeenCalledWith({ a, b });
    await run('forkDiff', 'root', { ...evil, other: 'f1' });
    expect(forks.diff).toHaveBeenCalledWith({ a, b });
    await run('forkKeep', 'root', { ...evil, other: 'f1' });
    expect(forks.keep).toHaveBeenCalledWith({
      keep: a,
      other: b,
      live: ['f1'],
    });
    await run('forkCreate', 'root', { ...evil, turn: 1, title: 'x' });
    expect(forks.create).toHaveBeenCalledWith({
      harness: 'claude',
      sessionId: 'root',
      cwd: '/r/pkg',
      turn: 1,
      title: 'x',
    });
  });

  it('keep counts working, queued, sub-agent and silent sessions as busy', async () => {
    const live = ['root', 'f1'];
    const busyOf = async (o: Parameters<typeof setup>[0]): Promise<unknown> => {
      const { run, forks } = setup({ live, ...o });
      await run('forkKeep', 'f1', { other: 'root' });
      const calls = forks.keep.mock.calls as unknown as [{ live: string[] }][];
      return calls[0]?.[0].live;
    };
    expect(await busyOf({})).toEqual([]);
    expect(await busyOf({ running: ['root'] })).toEqual(['root']);
    expect(
      await busyOf({
        status: { f1: { state: 'idle', pending: 0, agents: 1 } },
      }),
    ).toEqual(['f1']);
    vi.useFakeTimers();
    const hung = busyOf({ status: { root: 'hang' } });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await hung).toEqual(['root']);
  });

  it('create refuses the running turn, uncounted turns, Codex turn 0 and an unknown session', async () => {
    const p = (turn: number) => ({ turn, title: 'x' });
    const busy = setup({ live: ['root'], snap: { state: 'running' } });
    expect(await busy.run('forkCreate', 'root', p(2))).toEqual({
      ok: false,
      error: TURN_RUNNING,
    });
    expect(await busy.run('forkCreate', 'root', p(1))).toMatchObject({
      ok: true,
    });
    const blind = setup({ live: ['root'], snap: { noFork: 'unknown' } });
    expect(await blind.run('forkCreate', 'root', p(1))).toMatchObject({
      ok: false,
    });
    const codex = setup({ harness: 'codex' });
    expect(await codex.run('forkCreate', 'root', p(0))).toMatchObject({
      ok: false,
    });
    expect(codex.forks.create).not.toHaveBeenCalled();
    await expect(setup().run('forkCreate', 'nobody', p(1))).rejects.toThrow(
      UNKNOWN_SESSION,
    );
  });

  it('list gives one family only, with its live states and seen times', async () => {
    const { run } = setup({
      live: ['root', 'f2', 'g1'],
      status: { f2: { state: 'idle', pending: 0, lastTurnEndedAt: 9 } },
    });
    expect(await run('forkList', 'f1', undefined)).toEqual({
      records: [RECORDS[0], RECORDS[1]],
      live: [
        { sessionId: 'root', state: 'idle', pending: 0 },
        { sessionId: 'f2', state: 'idle', pending: 0, lastTurnEndedAt: 9 },
      ],
      seen: { since: 5, seen: { f1: 7 } },
      now: 1000,
    });
    expect(await run('forkList', 'lonely', undefined)).toMatchObject({
      records: [],
      live: [],
    });
  });

  it('one hung session does not hold up the list: it is busy, never missing', async () => {
    vi.useFakeTimers();
    const { run } = setup({
      live: ['root', 'f1'],
      status: { root: 'hang' },
    });
    const listed = run('forkList', 'f1', undefined);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await listed).toMatchObject({
      live: [
        { sessionId: 'root', state: 'running', pending: 0 },
        { sessionId: 'f1', state: 'idle', pending: 0 },
      ],
    });
  });

  it('compare marks files outside a side’s own folder', async () => {
    const { run, forks } = setup({ cwds: { root: '/r/pkg', f1: '/w/f1/pkg' } });
    const cmp = compared();
    forks.compare.mockResolvedValue({
      ...cmp,
      a: {
        ...cmp.a,
        files: [
          file('pkg/in.ts'),
          file('pkgs/out.ts'),
          { ...file('gone.ts'), kind: 'deleted' },
        ],
      },
    });
    const r = (await run('forkCompare', 'root', {
      other: 'f1',
    })) as ForkCompare;
    expect(r.a.files.map((f) => f.outside)).toEqual([
      undefined,
      true,
      undefined,
    ]);
  });

  it('seen is written at the computer’s time, for forks only', async () => {
    const { run, forks } = setup();
    await run('forkSeen', 'f1', { at: 99_999 });
    expect(forks.markSeen).toHaveBeenCalledWith('f1', 1000);
    await expect(run('forkSeen', 'root', undefined)).rejects.toThrow(
      'not a fork',
    );
  });
});

describe('host forks: replies fit a frame and say what was cut', () => {
  it('a long diff is cut at a line and marked; also when it is not ASCII', () => {
    const head = 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n';
    const long = fitDiff({
      text: head + '+line\n'.repeat(40_000),
      truncated: false,
    });
    expect(long.truncated).toBe(true);
    expect(long.text.length).toBeLessThanOrEqual(PHONE_TEXT_MAX + 1);
    expect(long.text.endsWith('\n')).toBe(true);
    const wide = fitDiff({
      text: head + '+日本語日本語\n'.repeat(20_000),
      truncated: false,
    });
    expect(wide.truncated).toBe(true);
    expect(jsonBytes(wide)).toBeLessThan(MAX_FRAME_BYTES);
    expect(fitDiff({ text: head, truncated: false })).toEqual({
      text: head,
      truncated: false,
    });
    expect(fitDiff({ text: head, truncated: true }).truncated).toBe(true);
  });

  it('a changed image does not use up the diff: its body is dropped', () => {
    const text = [
      'diff --git a/i.png b/i.png',
      'index 1..2 100644',
      'GIT binary patch',
      'literal 90000',
      ...Array.from({ length: 2000 }, () => 'z'.repeat(60)),
      '',
      'diff --git a/x b/x',
      '--- a/x',
      '+++ b/x',
      '@@ -1 +1 @@',
      '-GIT binary patch',
      '+b',
      '',
    ].join('\n');
    const r = fitDiff({ text, truncated: false });
    expect(r.truncated).toBe(false);
    expect(r.text).not.toContain('zzz');
    expect(r.text).toContain('GIT binary patch\ndiff --git a/x b/x');
    expect(r.text.endsWith('-GIT binary patch\n+b\n')).toBe(true);
  });

  it('compare keeps the real counts when the file lists are cut', () => {
    expect(fitCompare(compared())).toEqual(compared());
    const r = fitCompare(compared(3000));
    expect(jsonBytes(r)).toBeLessThan(MAX_FRAME_BYTES);
    expect(r.a.files.length).toBeGreaterThan(0);
    expect(r.a.files.length).toBeLessThan(3000);
    expect(r.a.fileCount).toBe(3000);
    expect(r.changedPaths).toBe(6000);
  });

  it('a huge family loses its oldest settled forks first, never the one asked about', () => {
    const records = Array.from({ length: 400 }, (_, i) =>
      rec({
        forkId: `f${i}`,
        createdAt: i,
        title: 'x'.repeat(i === 399 ? 5000 : 180),
        status: i % 2 === 0 ? 'kept' : 'active',
      }),
    );
    const all = {
      records,
      live: [{ sessionId: 'f2', state: 'idle' as const, pending: 0 }],
      seen: { since: 0, seen: { f2: 1, f399: 2 } },
      now: 1,
    };
    const r = fitFamily(all, 'f0');
    expect(jsonBytes(r)).toBeLessThan(MAX_FRAME_BYTES);
    expect(r.omitted).toBe(400 - r.records.length);
    const left = r.records.map((x) => x.forkId);
    // Asked about, though the oldest and settled.
    expect(left).toContain('f0');
    expect(left).not.toContain('f2');
    expect(left).toContain('f399');
    expect(r.live).toEqual([]);
    expect(r.seen.seen).toEqual({ f399: 2 });
    // With room for every active fork, only settled ones go.
    const mostlySettled = records.map((x) => ({
      ...x,
      status: x.createdAt % 4 === 1 ? ('active' as const) : ('kept' as const),
    }));
    const few = fitFamily({ ...all, records: mostlySettled }, 'f0');
    expect(few.omitted).toBeGreaterThan(0);
    expect(few.records.filter((x) => x.status === 'active')).toHaveLength(100);
    const small = { ...all, records: records.slice(0, 3) };
    expect(fitFamily(small, 'f0')).toEqual(small);
  });

  it('a Keep that wrote thousands of files still answers', () => {
    const many = Array.from(
      { length: 9000 },
      (_, i) => `${'p'.repeat(300)}${i}`,
    );
    const r = fitKeep({
      ok: true,
      recoveryRef: 'refs/x',
      written: many,
      deleted: many,
      skipped: many.map((path) => ({ path, reason: 'nested-repo' as const })),
    });
    expect(jsonBytes(r)).toBeLessThan(MAX_FRAME_BYTES);
    expect(r).toMatchObject({ ok: true, skippedCount: 9000 });
  });
});
