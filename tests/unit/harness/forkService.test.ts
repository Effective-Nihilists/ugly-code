import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNodeUglyNative } from 'ugly-app/native';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type {
  ConversationForker,
  ForkRecord,
} from '../../../shared/harness/forks';
import {
  compareForks,
  createFork,
  deleteClaudeSession,
  keepFork,
  listForks,
  type ForkServiceDeps,
} from '../../../client/harness/forks/forkService';
import {
  forksPath,
  readForks,
  updateForks,
  type ForkStoreFs,
} from '../../../client/harness/forks/forkStore';
import { claudeSessionPaths } from '../../../client/harness/index/sessionDisk';
import { listSessionRows } from '../../../client/harness/index/sessionIndex';

const dirs: string[] = [];

// The default vitest UglyNative mock scripts processes; these tests need real git.
let savedNative: unknown;
beforeAll(() => {
  savedNative = (globalThis as { UglyNative?: unknown }).UglyNative;
  (globalThis as { UglyNative?: unknown }).UglyNative = createNodeUglyNative();
});
afterAll(() => {
  (globalThis as { UglyNative?: unknown }).UglyNative = savedNative;
});
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const fs: ForkStoreFs = {
  readFile: (p) => readFile(p, 'utf8'),
  writeFile: (p, d) => writeFile(p, d, 'utf8'),
  rename: (a, b) => rename(a, b),
  mkdir: async (p) => {
    await mkdir(p, { recursive: true });
  },
};

function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function tmp(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

function mkRepo(): string {
  const dir = tmp('ugly-code-forksvc-');
  sh(dir, 'init', '-q');
  sh(dir, 'config', 'user.email', 'test@example.com');
  sh(dir, 'config', 'user.name', 'Test');
  mkdirSync(join(dir, 'pkg'));
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  writeFileSync(join(dir, 'pkg', 'b.txt'), 'bee\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

function fakeForker(
  fork: ConversationForker['fork'] = async () => ({
    sessionId: crypto.randomUUID(),
  }),
): ConversationForker {
  return { harness: 'claude', fork: vi.fn(fork) };
}

function makeDeps(
  home: string,
  over: Partial<ForkServiceDeps> = {},
): ForkServiceDeps {
  const forker = fakeForker();
  return {
    home,
    fs,
    forkerFor: (h) => (h === 'claude' ? forker : undefined),
    readSummary: async () => 'a summary',
    titleOf: async () => 'Source',
    stopProxy: vi.fn(async () => {}),
    deleteConversation: vi.fn(async () => {}),
    now: () => 1000,
    newId: () => crypto.randomUUID(),
    ...over,
  };
}

const SRC = '11111111-1111-1111-1111-111111111111';

/** A repo with two sibling forks of SRC at turn 1. */
async function twoForks() {
  const repo = mkRepo();
  const home = tmp('ugly-code-home-');
  let n = 0;
  const forker = fakeForker(async () => ({ sessionId: `f${String(++n)}` }));
  const d = makeDeps(home, { forkerFor: () => forker, now: () => 777 });
  const mk = async () => {
    const r = await createFork(d, {
      harness: 'claude',
      sessionId: SRC,
      cwd: repo,
      turn: 1,
      title: 'side',
    });
    if (!r.ok) throw new Error(r.error);
    return r.record;
  };
  const a = await mk();
  const b = await mk();
  return { repo, home, d, a, b };
}

describe('fork service', () => {
  it('forkCreate keeps the subfolder', async () => {
    const repo = mkRepo();
    const home = tmp('ugly-code-home-');
    const forker = fakeForker(async () => ({ sessionId: 'fork-1' }));
    const d = makeDeps(home, { forkerFor: () => forker });
    const r = await createFork(d, {
      harness: 'claude',
      sessionId: SRC,
      cwd: join(repo, 'pkg'),
      turn: 2,
      title: 'Try B',
    });
    if (!r.ok) throw new Error(r.error);
    const rec = r.record;
    expect(rec.forkId).toBe('fork-1');
    expect(rec.rootSessionId).toBe(SRC);
    expect(rec.repoRoot).toBe(repo);
    expect(rec.worktree.startsWith(join(home, '.ugly-code', 'forks'))).toBe(
      true,
    );
    expect(rec.cwd).toBe(join(rec.worktree, 'pkg'));
    expect(readFileSync(join(rec.cwd, 'b.txt'), 'utf8')).toBe('bee\n');
    expect(rec.baseIsTurnEnd).toBe(false);
    expect(forker.fork).toHaveBeenCalledWith(
      expect.objectContaining({ newCwd: rec.cwd, turn: 2 }),
    );
    // The base is pinned under the fork's own id.
    expect(
      sh(repo, 'rev-parse', 'refs/ugly-code/fork-1/fork-base').trim(),
    ).toBe(rec.baseCommit);
    expect(await listForks(d, SRC)).toEqual([rec]);

    // A fork of the fork joins the same family and the same main repo.
    const r2 = await createFork(
      makeDeps(home, {
        forkerFor: () => fakeForker(async () => ({ sessionId: 'fork-2' })),
      }),
      {
        harness: 'claude',
        sessionId: 'fork-1',
        cwd: rec.cwd,
        turn: 0,
        title: 'C',
      },
    );
    if (!r2.ok) throw new Error(r2.error);
    expect(r2.record.rootSessionId).toBe(SRC);
    expect(r2.record.repoRoot).toBe(repo);
    expect(r2.record.cwd).toBe(join(r2.record.worktree, 'pkg'));
  });

  it('forkCreate removes the worktree when the forker throws', async () => {
    const repo = mkRepo();
    const home = tmp('ugly-code-home-');
    let seen = '';
    const forker = fakeForker(async (req) => {
      seen = req.newCwd;
      throw new Error('Turn 9 not found');
    });
    const r = await createFork(makeDeps(home, { forkerFor: () => forker }), {
      harness: 'claude',
      sessionId: SRC,
      cwd: repo,
      turn: 9,
      title: 'x',
    });
    expect(r).toEqual({ ok: false, error: 'Could not fork: Turn 9 not found' });
    expect(seen).not.toBe('');
    expect(existsSync(seen)).toBe(false);
    expect(sh(repo, 'worktree', 'list', '--porcelain')).not.toContain(seen);
    expect(sh(repo, 'for-each-ref', 'refs/ugly-code')).toBe('');
    expect(await readForks(fs, home)).toEqual([]);
  });

  it('forkCreate refuses outside a git repo with "Forks need a git repo"', async () => {
    const home = tmp('ugly-code-home-');
    const r = await createFork(makeDeps(home), {
      harness: 'claude',
      sessionId: SRC,
      cwd: tmp('ugly-code-norepo-'),
      turn: 1,
      title: 'x',
    });
    expect(r).toEqual({ ok: false, error: 'Forks need a git repo' });
  });

  it('keep refuses while a side is busy', async () => {
    const home = tmp('ugly-code-home-');
    const d = makeDeps(home);
    const side = (id: string) => ({ sessionId: id, cwd: '/r' });
    expect(
      await keepFork(d, { keep: side('a'), other: side('b'), live: ['b'] }),
    ).toEqual({
      ok: false,
      error: 'Wait for both to finish',
    });
    expect(d.stopProxy).not.toHaveBeenCalled();
  });

  it('keep marks kept and discarded and removes worktrees', async () => {
    const { repo, home, d, a, b } = await twoForks();
    writeFileSync(join(a.worktree, 'a.txt'), 'from A\n');
    writeFileSync(join(b.worktree, 'a.txt'), 'from B\n');
    writeFileSync(join(b.worktree, 'new.txt'), 'only B\n');

    const cmp = await compareForks(d, {
      a: { sessionId: a.forkId, cwd: a.cwd },
      b: { sessionId: b.forkId, cwd: b.cwd },
    });
    if ('error' in cmp) throw new Error(cmp.error);
    expect(cmp.a.files.map((f) => f.path)).toEqual(['a.txt']);
    expect(cmp.b.files.map((f) => f.path).sort()).toEqual(['a.txt', 'new.txt']);
    const note = 'Files are from when you forked, not from turn 1';
    expect(cmp.a.baseNote).toBe(note);
    expect(cmp.b.baseNote).toBe(note);

    const r = await keepFork(d, {
      keep: { sessionId: a.forkId, cwd: a.cwd },
      other: { sessionId: b.forkId, cwd: b.cwd },
      live: [],
    });
    if (!r.ok) throw new Error(r.error);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('from A\n');
    // B's new file is a path either side changed: A's version is "absent".
    expect(existsSync(join(repo, 'new.txt'))).toBe(false);
    expect(existsSync(a.worktree)).toBe(false);
    expect(existsSync(b.worktree)).toBe(false);
    expect(d.stopProxy).toHaveBeenCalledWith('claude', a.forkId);
    expect(d.stopProxy).toHaveBeenCalledWith('claude', b.forkId);
    const recs = await readForks(fs, home);
    const by = (id: string): ForkRecord | undefined =>
      recs.find((x) => x.forkId === id);
    expect(by(a.forkId)).toMatchObject({ status: 'kept', endedAt: 777 });
    expect(by(b.forkId)).toMatchObject({ status: 'discarded', endedAt: 777 });
  });

  it('keep refuses a pair whose Keep already ran', async () => {
    const { repo, home, d, a, b } = await twoForks();
    writeFileSync(join(a.worktree, 'a.txt'), 'from A\n');
    const first = await keepFork(d, {
      keep: { sessionId: a.forkId, cwd: a.cwd },
      other: { sessionId: b.forkId, cwd: b.cwd },
      live: [],
    });
    if (!first.ok) throw new Error(first.error);
    writeFileSync(join(repo, 'a.txt'), 'my edit\n');
    const after = await readForks(fs, home);
    vi.mocked(d.stopProxy).mockClear();
    // The same Keep again (a double submit), and B against A from a stale page.
    for (const [keep, other] of [
      [a, b],
      [b, a],
    ] as const) {
      expect(
        await keepFork(d, {
          keep: { sessionId: keep.forkId, cwd: keep.cwd },
          other: { sessionId: other.forkId, cwd: other.cwd },
          live: [],
        }),
      ).toEqual({ ok: false, error: 'Keep already ran for one of these' });
    }
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('my edit\n');
    expect(await readForks(fs, home)).toEqual(after);
    expect(d.stopProxy).not.toHaveBeenCalled();
  });

  it('two Keeps at once (a computer and a phone): one runs, the other is refused', async () => {
    const { repo, d, a, b } = await twoForks();
    writeFileSync(join(a.worktree, 'a.txt'), 'from A\n');
    writeFileSync(join(b.worktree, 'a.txt'), 'from B\n');
    const side = (r: ForkRecord) => ({ sessionId: r.forkId, cwd: r.cwd });
    const [first, second] = await Promise.all([
      keepFork(d, { keep: side(a), other: side(b), live: [] }),
      keepFork(d, { keep: side(b), other: side(a), live: [] }),
    ]);
    const lost = first.ok ? second : first;
    expect([first.ok, second.ok].filter(Boolean)).toHaveLength(1);
    expect(lost).toEqual({ ok: false, error: 'Keep is already running' });
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe(
      first.ok ? 'from A\n' : 'from B\n',
    );
    // The lock is gone: a third Keep is refused for the real reason.
    expect(
      await keepFork(d, { keep: side(a), other: side(b), live: [] }),
    ).toEqual({ ok: false, error: 'Keep already ran for one of these' });
  });

  it('forkCreate deletes the copied conversation when the store write fails', async () => {
    const repo = mkRepo();
    const home = tmp('ugly-code-home-');
    let wt = '';
    const forker = fakeForker(async (req) => {
      wt = req.newCwd;
      return { sessionId: 'fork-x' };
    });
    const failingFs: ForkStoreFs = {
      ...fs,
      writeFile: async () => {
        throw new Error('disk full');
      },
    };
    const d = makeDeps(home, { fs: failingFs, forkerFor: () => forker });
    const r = await createFork(d, {
      harness: 'claude',
      sessionId: SRC,
      cwd: repo,
      turn: 2,
      title: 'x',
    });
    expect(r).toEqual({ ok: false, error: 'Could not fork: disk full' });
    expect(d.deleteConversation).toHaveBeenCalledWith({
      harness: 'claude',
      sessionId: 'fork-x',
      cwd: repo,
    });
    expect(existsSync(wt)).toBe(false);
    expect(sh(repo, 'for-each-ref', 'refs/ugly-code')).toBe('');

    // Turn 0 copied no transcript: nothing to delete.
    const d0 = makeDeps(home, { fs: failingFs, forkerFor: () => forker });
    await createFork(d0, {
      harness: 'claude',
      sessionId: SRC,
      cwd: repo,
      turn: 0,
      title: 'x',
    });
    expect(d0.deleteConversation).not.toHaveBeenCalled();
  });

  it('a failed keep leaves records and worktrees alone', async () => {
    const { repo, home, d, a, b } = await twoForks();
    writeFileSync(join(a.worktree, 'a.txt'), 'from A\n');
    // A fork point git cannot read makes keepSide fail.
    await updateForks(fs, home, (all) =>
      all.map((r) => ({ ...r, baseCommit: 'f'.repeat(40) })),
    );
    const before = await readForks(fs, home);
    const r = await keepFork(d, {
      keep: { sessionId: a.forkId, cwd: a.cwd },
      other: { sessionId: b.forkId, cwd: b.cwd },
      live: [],
    });
    expect(r.ok).toBe(false);
    expect(await readForks(fs, home)).toEqual(before);
    expect(existsSync(a.worktree)).toBe(true);
    expect(existsSync(b.worktree)).toBe(true);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('one\n');
  });

  it('deleting a fork session deletes from its source folder and forgets it', async () => {
    const repo = mkRepo();
    const home = tmp('ugly-code-home-');
    const id = '0a1b2c3d-1111-2222-3333-444455556666';
    const d = makeDeps(home, {
      forkerFor: () => fakeForker(async () => ({ sessionId: id })),
    });
    const made = await createFork(d, {
      harness: 'claude',
      sessionId: SRC,
      cwd: join(repo, 'pkg'),
      turn: 1,
      title: 'x',
    });
    if (!made.ok) throw new Error(made.error);
    const rec = made.record;
    expect(rec.sourceCwd).not.toBe(rec.repoRoot);
    const rm = vi.fn(async () => {});
    const deleteSdkSession = vi.fn(async () => {});
    const pruneRefs = vi.fn(async () => {});
    const indexDeps = {
      home: '/h',
      listSessions: async () => [],
      stat: async () => null,
      readdir: async () => [],
      deleteSdkSession,
      rm,
      pruneRefs,
      readRange: async () => '',
    };
    // The page sends the row's cwd, which is the worktree.
    expect(
      await deleteClaudeSession(indexDeps, d, {
        sessionId: id,
        cwd: rec.cwd,
        live: [],
      }),
    ).toEqual({ ok: true });
    expect(deleteSdkSession).toHaveBeenCalledWith(id, rec.sourceCwd);
    expect(pruneRefs).toHaveBeenCalledWith(rec.repoRoot, id);
    const cleared = rm.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(cleared).toContain(claudeSessionPaths('/h', rec.sourceCwd, id)[1]);
    expect(cleared).toContain(claudeSessionPaths('/h', rec.repoRoot, id)[1]);
    expect(existsSync(rec.worktree)).toBe(false);
    expect(sh(repo, 'worktree', 'list')).not.toContain(rec.worktree);
    expect(await readForks(fs, home)).toEqual([]);

    // A plain session still deletes at the cwd it was given.
    deleteSdkSession.mockClear();
    const plain = '9a1b2c3d-1111-2222-3333-444455556666';
    await deleteClaudeSession(indexDeps, d, {
      sessionId: plain,
      cwd: '/r',
      live: [],
    });
    expect(deleteSdkSession).toHaveBeenCalledWith(plain, '/r');
  });

  it('missing worktree falls back to repo cwd', async () => {
    const home = tmp('ugly-code-home-');
    const base = {
      harness: 'claude' as const,
      sourceSessionId: SRC,
      rootSessionId: SRC,
      sourceTurn: 1,
      repoRoot: '/r',
      sourceCwd: '/r/pkg',
      baseCommit: 'abc',
      baseIsTurnEnd: true,
      title: 't',
      createdAt: 1,
      status: 'active' as const,
    };
    await updateForks(fs, home, () => [
      { ...base, forkId: 'live-fork', worktree: '/wt/1', cwd: '/wt/1/pkg' },
      { ...base, forkId: 'gone-fork', worktree: '/wt/2', cwd: '/wt/2/pkg' },
      // Forked from another fork whose worktree is gone too: back to the main checkout.
      {
        ...base,
        forkId: 'orphan',
        sourceSessionId: 'gone-fork',
        sourceCwd: '/wt/2/pkg',
        worktree: '/wt/3',
        cwd: '/wt/3/pkg/sub',
      },
    ]);
    const session = (sessionId: string, summary: string) => ({
      sessionId,
      summary,
      lastModified: 5,
      cwd: '/r/pkg',
    });
    const rows = await listSessionRows(
      {
        home: '/h',
        listSessions: async () => [
          session(SRC, 'Source title'),
          session('live-fork', 'L'),
          session('gone-fork', 'G'),
          session('orphan', 'O'),
        ],
        stat: async () => null,
        readdir: async () => [],
        deleteSdkSession: async () => {},
        rm: async () => {},
        pruneRefs: async () => {},
        readRange: async () => '',
        forks: {
          records: () => readForks(fs, home),
          exists: async (p) => p === '/wt/1' || p === '/r/pkg',
        },
      },
      [],
    );
    const by = (id: string) => rows.find((r) => r.sessionId === id);
    expect(by(SRC)?.fork).toBeUndefined();
    expect(by('live-fork')?.cwd).toBe('/wt/1/pkg');
    expect(by('live-fork')?.fork).toEqual({
      sourceSessionId: SRC,
      rootSessionId: SRC,
      status: 'active',
      sourceTitle: 'Source title',
      createdAt: 1,
      repoRoot: '/r',
    });
    expect(by('gone-fork')?.cwd).toBe('/r/pkg');
    expect(by('orphan')?.cwd).toBe('/r/pkg/sub');
  });

  it('forkStore survives a corrupt file', async () => {
    const home = tmp('ugly-code-home-');
    mkdirSync(join(home, '.ugly-code'));
    writeFileSync(forksPath(home), '{ not json');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await readForks(fs, home)).toEqual([]);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
    expect(existsSync(`${forksPath(home)}.bak`)).toBe(true);

    // Another reader moved it first: still empty, no throw.
    writeFileSync(forksPath(home), '{ not json');
    const gone: ForkStoreFs = {
      ...fs,
      rename: async () => {
        throw Object.assign(new Error('gone'), { code: 'ENOENT' });
      },
    };
    const err2 = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await readForks(gone, home)).toEqual([]);
    err2.mockRestore();
  });
});
