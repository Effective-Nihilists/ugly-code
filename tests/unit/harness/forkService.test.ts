import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNodeUglyNative } from 'ugly-app/native';
import { z } from 'zod';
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
import { ForkCompareSchema } from '../../../shared/harness/forks';
import {
  MAX_UNTRACKED_BYTES,
  listRecoveries,
  restoreRecovery,
} from '../../../client/harness/git/turnSnapshots';
import {
  compareForks,
  createFork,
  deleteClaudeSession,
  forgetFork,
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
    busy: vi.fn(async () => []),
    sessionExists: async () => true,
    stopProxy: vi.fn(async () => {}),
    deleteConversation: vi.fn(async () => {}),
    now: () => 1000,
    newId: () => crypto.randomUUID(),
    ...over,
  };
}

const SRC = '11111111-1111-1111-1111-111111111111';

const sideOf = (r: ForkRecord) => ({ sessionId: r.forkId, cwd: r.cwd });

/** A sparse file over the snapshot limit that starts with `mark`. */
function big(path: string, mark: string): void {
  writeFileSync(path, mark);
  truncateSync(path, MAX_UNTRACKED_BYTES + 10);
}
function headOf(path: string): string {
  const fd = openSync(path, 'r');
  try {
    const b = Buffer.alloc(1);
    readSync(fd, b);
    return b.toString();
  } finally {
    closeSync(fd);
  }
}

/** Every file under `dir` but git's own: path to content and time, a large file by its start. */
function filesIn(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string): void => {
    for (const n of readdirSync(join(dir, rel))) {
      if (n === '.git') continue;
      const at = join(rel, n);
      const st = lstatSync(join(dir, at));
      if (st.isDirectory()) {
        out[`${at}/`] = '';
        walk(at);
      } else
        out[at] =
          `${String(st.mtimeMs)} ${String(st.size)} ${st.size > 1000 || (st.mode & 0o400) === 0 ? '' : readFileSync(join(dir, at), 'utf8')}`;
    }
  };
  walk('');
  return out;
}

/** One fork `a` of SRC, and a way to make more. */
async function forkMaker() {
  const t = await twoForks();
  await forgetFork(t.d, t.b);
  return t;
}

/** A repo with two sibling forks of SRC at turn 1. */
async function twoForks() {
  const repo = mkRepo();
  const home = tmp('ugly-code-home-');
  let n = 0;
  const forker = fakeForker(async () => ({ sessionId: `f${String(++n)}` }));
  const d = makeDeps(home, { forkerFor: () => forker, now: () => 777 });
  const mk = async (from?: ForkRecord) => {
    const r = await createFork(d, {
      harness: 'claude',
      sessionId: from?.forkId ?? SRC,
      cwd: from?.cwd ?? repo,
      turn: 1,
      title: 'side',
    });
    if (!r.ok) throw new Error(r.error);
    return r.record;
  };
  const a = await mk();
  const b = await mk();
  return { repo, home, d, a, b, fork: mk };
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

  it('keep of a fork of a fork brings the work of the fork it came from', async () => {
    const { repo, home, d, a, fork } = await forkMaker();
    writeFileSync(join(a.worktree, 'x.txt'), 'from A\n');
    const b = await fork(a);
    writeFileSync(join(b.worktree, 'y.txt'), 'from B\n');
    const pair = { a: sideOf(b), b: sideOf(a) };
    const cmp = await compareForks(d, pair);
    if ('error' in cmp) throw new Error(cmp.error);
    // Shown since B's own fork point; Keep counts since A's.
    expect(cmp.a.files.map((f) => f.path)).toEqual(['y.txt']);
    expect(cmp.keep).toEqual({ a: 2, b: 2 });
    const r = await keepFork(d, { keep: pair.a, other: pair.b, live: [] });
    if (!r.ok) throw new Error(r.error);
    expect(r.written).toEqual(['x.txt', 'y.txt']);
    expect(readFileSync(join(repo, 'x.txt'), 'utf8')).toBe('from A\n');
    expect(readFileSync(join(repo, 'y.txt'), 'utf8')).toBe('from B\n');
    expect(existsSync(a.worktree)).toBe(false);
    expect(existsSync(b.worktree)).toBe(false);
    expect((await readForks(fs, home)).map((x) => x.status)).toEqual([
      'discarded',
      'kept',
    ]);
  });

  it('keep between two forks of a fork brings its work, also after it was deleted', async () => {
    const { repo, d, a, fork } = await forkMaker();
    writeFileSync(join(a.worktree, 'x.txt'), 'from A\n');
    const b = await fork(a);
    const c = await fork(a);
    const e = await fork(b);
    writeFileSync(join(e.worktree, 'y.txt'), 'from E\n');
    // The records that said where x.txt came from go.
    await forgetFork(d, a);
    await forgetFork(d, b);
    const r = await keepFork(d, {
      keep: sideOf(e),
      other: sideOf(c),
      live: [],
    });
    if (!r.ok) throw new Error(r.error);
    expect(readFileSync(join(repo, 'x.txt'), 'utf8')).toBe('from A\n');
    expect(readFileSync(join(repo, 'y.txt'), 'utf8')).toBe('from E\n');
  });

  it('keep copies an untracked file too large for a snapshot', async () => {
    const { repo, d, a, b } = await twoForks();
    mkdirSync(join(a.worktree, 'media'));
    big(join(a.worktree, 'media', 'clip.mov'), 'A');
    const cmp = await compareForks(d, { a: sideOf(a), b: sideOf(b) });
    expect('error' in cmp ? cmp.error : cmp.keep).toEqual({ a: 1, b: 0 });
    const r = await keepFork(d, {
      keep: sideOf(a),
      other: sideOf(b),
      live: [],
    });
    expect(r).toMatchObject({ ok: true, written: ['media/clip.mov'] });
    expect(r).not.toHaveProperty('leftFolders');
    expect(headOf(join(repo, 'media', 'clip.mov'))).toBe('A');
    expect(readdirSync(join(repo, 'media'))).toEqual(['clip.mov']);
    expect(existsSync(a.worktree)).toBe(false);
  });

  it('keep never replaces a large untracked file of the main folder', async () => {
    const { repo, d, a, b } = await twoForks();
    big(join(repo, 'clip.mov'), 'M');
    big(join(repo, 'data.bin'), 'M');
    big(join(a.worktree, 'clip.mov'), 'A');
    writeFileSync(join(a.worktree, 'data.bin'), 'small\n');
    const r = await keepFork(d, {
      keep: sideOf(a),
      other: sideOf(b),
      live: [],
    });
    if (!r.ok) throw new Error(r.error);
    expect(r.skipped.map((s) => s.path).sort()).toEqual([
      'clip.mov',
      'data.bin',
    ]);
    expect(headOf(join(repo, 'clip.mov'))).toBe('M');
    expect(headOf(join(repo, 'data.bin'))).toBe('M');
    // A's versions are nowhere else: its folder stays, and Keep says so.
    expect(r.leftFolders).toEqual([a.worktree]);
    expect(headOf(join(a.worktree, 'clip.mov'))).toBe('A');
    expect(existsSync(b.worktree)).toBe(false);
  });

  it('keep never writes over a file git ignores in the main folder', async () => {
    const { repo, d, a, b } = await twoForks();
    writeFileSync(join(repo, '.git', 'info', 'exclude'), 'secret.txt\n');
    writeFileSync(join(repo, 'secret.txt'), 'mine\n');
    writeFileSync(join(a.worktree, 'secret.txt'), 'theirs\n');
    sh(a.worktree, 'add', '-f', 'secret.txt');
    const left = await keepFork(d, {
      keep: sideOf(a),
      other: sideOf(b),
      live: [],
    });
    if (!left.ok) throw new Error(left.error);
    expect(left.skipped).toEqual([
      { path: 'secret.txt', reason: 'file-in-the-way' },
    ]);
    expect(readFileSync(join(repo, 'secret.txt'), 'utf8')).toBe('mine\n');
    expect(left.leftFolders).toEqual([a.worktree]);
  });

  it('keep leaves a discarded fork that holds a nested repo or a large file', async () => {
    const { d, a, b, fork } = await twoForks();
    const inner = join(b.worktree, 'inner');
    mkdirSync(inner);
    sh(inner, 'init', '-q');
    writeFileSync(join(inner, 'n.txt'), 'n\n');
    sh(inner, 'add', '.');
    sh(
      inner,
      '-c',
      'user.name=T',
      '-c',
      'user.email=t@example.com',
      'commit',
      '-qm',
      'x',
    );
    const r = await keepFork(d, {
      keep: sideOf(a),
      other: sideOf(b),
      live: [],
    });
    expect(r).toMatchObject({ ok: true, leftFolders: [b.worktree] });
    expect(readFileSync(join(inner, 'n.txt'), 'utf8')).toBe('n\n');

    const c = await fork();
    const e = await fork();
    big(join(e.worktree, 'clip.mov'), 'E');
    const r2 = await keepFork(d, {
      keep: sideOf(c),
      other: sideOf(e),
      live: [],
    });
    expect(r2).toMatchObject({ ok: true, leftFolders: [e.worktree] });
    expect(headOf(join(e.worktree, 'clip.mov'))).toBe('E');
  });

  it("the discarded fork's files come back into the main folder from its own menu", async () => {
    const { repo, home, d, a, b } = await twoForks();
    writeFileSync(join(a.worktree, 'a.txt'), 'from A\n');
    writeFileSync(join(b.worktree, 'a.txt'), 'from B\n');
    writeFileSync(join(b.worktree, 'only-b.txt'), 'B\n');
    // Work the fork committed is saved too, with its commit.
    writeFileSync(join(b.worktree, 'done.txt'), 'done\n');
    sh(b.worktree, 'add', 'done.txt');
    sh(b.worktree, 'commit', '-qm', 'B commit');
    const head = sh(b.worktree, 'rev-parse', 'HEAD').trim();
    const r = await keepFork(d, {
      keep: sideOf(a),
      other: sideOf(b),
      live: [],
    });
    if (!r.ok) throw new Error(r.error);
    expect(existsSync(b.worktree)).toBe(false);
    expect(existsSync(join(repo, 'only-b.txt'))).toBe(false);
    const [saved] = await listRecoveries(repo, b.forkId);
    expect(saved).toMatchObject({
      fork: true,
      paths: ['a.txt', 'done.txt', 'only-b.txt'],
    });
    if (!saved) throw new Error('nothing saved');
    sh(repo, 'merge-base', '--is-ancestor', head, saved.ref);
    await restoreRecovery(repo, b.forkId, saved.ref);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('from B\n');
    expect(readFileSync(join(repo, 'only-b.txt'), 'utf8')).toBe('B\n');
    expect(readFileSync(join(repo, 'done.txt'), 'utf8')).toBe('done\n');
    expect(await readForks(fs, home)).toHaveLength(2);
  });

  it('keep does not remove a fork whose files could not be saved', async () => {
    const { repo, d, a, b } = await twoForks();
    writeFileSync(join(a.worktree, 'a.txt'), 'from A\n');
    writeFileSync(join(b.worktree, 'a.txt'), 'from B\n');
    // A ref by the fork's own name leaves no room for refs under it.
    sh(repo, 'update-ref', '-d', `refs/ugly-code/${b.forkId}/fork-base`);
    sh(repo, 'update-ref', `refs/ugly-code/${b.forkId}`, 'HEAD');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await keepFork(d, {
      keep: sideOf(a),
      other: sideOf(b),
      live: [],
    });
    err.mockRestore();
    expect(r).toMatchObject({ ok: true, leftFolders: [b.worktree] });
    expect(readFileSync(join(b.worktree, 'a.txt'), 'utf8')).toBe('from B\n');
  });

  it('keeping the source writes nothing and saves the fork', async () => {
    const { repo, d, a } = await twoForks();
    writeFileSync(join(repo, 'a.txt'), 'my edit\n');
    writeFileSync(join(a.worktree, 'a.txt'), 'from A\n');
    const src = { sessionId: SRC, cwd: repo };
    const cmp = await compareForks(d, { a: src, b: sideOf(a) });
    expect('error' in cmp ? cmp.error : cmp.keep).toEqual({ a: 0, b: 1 });
    const r = await keepFork(d, { keep: src, other: sideOf(a), live: [] });
    expect(r).toMatchObject({ ok: true, written: [], deleted: [] });
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('my edit\n');
    expect(await listRecoveries(repo, a.forkId)).toHaveLength(1);
    expect(existsSync(a.worktree)).toBe(false);
  });

  it('compare lists ignored files only the fork has', async () => {
    const { repo, d, a, b } = await twoForks();
    writeFileSync(
      join(repo, '.git', 'info', 'exclude'),
      '.env\n.cache\nout/\ndeps/\n*.log\n',
    );
    for (const dir of [repo, a.worktree]) {
      mkdirSync(join(dir, 'deps'));
      writeFileSync(join(dir, 'deps', 'same.js'), 'same\n');
      writeFileSync(join(dir, '.cache'), 'same\n');
      writeFileSync(join(dir, '.env'), `KEY=${dir}\n`);
    }
    mkdirSync(join(a.worktree, 'out'));
    writeFileSync(join(a.worktree, 'out', 'r.txt'), 'r\n');
    for (let i = 0; i < 5; i++)
      writeFileSync(join(a.worktree, `n${String(i)}.log`), 'l\n');
    const cmp = await compareForks(d, { a: sideOf(a), b: sideOf(b) });
    if ('error' in cmp) throw new Error(cmp.error);
    expect(cmp.a.ignoredCount).toBe(7);
    expect(cmp.a.ignored).toHaveLength(5);
    expect(cmp.a.ignored).toContain('.env');
    expect(cmp.b.ignored).toBeUndefined();
    // A phone or page from before these fields still reads the reply.
    expect(ForkCompareSchema.parse(cmp)).toEqual(cmp);
  });

  it('compare announces an ignored folder too big to check, and what it cannot read', async () => {
    const { repo, d, a, b } = await twoForks();
    writeFileSync(
      join(repo, '.git', 'info', 'exclude'),
      'deps/\nlocked/\nlink\n',
    );
    for (const dir of [repo, a.worktree]) {
      mkdirSync(join(dir, 'deps'));
      for (let i = 0; i < 2100; i++)
        writeFileSync(join(dir, 'deps', `f${String(i)}`), 'same\n');
      mkdirSync(join(dir, 'locked'));
      writeFileSync(join(dir, 'locked', 'k'), 'same\n');
      symlinkSync(dir, join(dir, 'link'));
    }
    writeFileSync(join(a.worktree, 'deps', 'zzz-new'), 'only here\n');
    chmodSync(join(repo, 'locked', 'k'), 0);
    const cmp = await compareForks(d, { a: sideOf(a), b: sideOf(b) });
    if ('error' in cmp) throw new Error(cmp.error);
    expect(cmp.a.ignored).toEqual(['deps/', 'link', 'locked/']);
  });

  it('compare counts the files Keep deletes from the main folder', async () => {
    const { repo, d, a, b } = await twoForks();
    rmSync(join(a.worktree, 'a.txt'));
    rmSync(join(a.worktree, 'pkg', 'b.txt'));
    writeFileSync(join(a.worktree, 'new.txt'), 'n\n');
    // Already gone from the main folder: Keep has nothing to delete there.
    rmSync(join(repo, 'a.txt'));
    const cmp = await compareForks(d, { a: sideOf(a), b: sideOf(b) });
    if ('error' in cmp) throw new Error(cmp.error);
    expect(cmp.keep).toEqual({ a: 3, b: 3 });
    expect(cmp.keepDeletes).toEqual({ a: 1, b: 0 });
    expect(ForkCompareSchema.parse(cmp)).toEqual(cmp);
  });

  it('a Keep whose copy fails changes nothing, and a retry keeps the real version', async () => {
    const { repo, home, d, a, b } = await twoForks();
    writeFileSync(join(repo, 'a.txt'), 'my edit\n');
    writeFileSync(join(a.worktree, 'a.txt'), 'from A\n');
    rmSync(join(a.worktree, 'pkg', 'b.txt'));
    writeFileSync(join(b.worktree, 'only-b.txt'), 'B\n');
    const clip = join(a.worktree, 'clip.mov');
    big(clip, 'A');
    chmodSync(clip, 0);
    const before = [repo, a.worktree, b.worktree].map(filesIn);
    const refs = sh(repo, 'for-each-ref', '--format=%(refname)');
    const p = { keep: sideOf(a), other: sideOf(b), live: [] };
    const r = await keepFork(d, p);
    expect(r.ok ? '' : r.error).toMatch(/^Keep failed\. Nothing was changed\./);
    expect([repo, a.worktree, b.worktree].map(filesIn)).toEqual(before);
    expect((await readForks(fs, home)).map((x) => x.status)).toEqual([
      'active',
      'active',
    ]);
    // Nothing in either fork's menu that would put another version over its files.
    expect(sh(repo, 'for-each-ref', '--format=%(refname)')).toBe(refs);

    chmodSync(clip, 0o644);
    expect(await keepFork(d, p)).toMatchObject({ ok: true, skipped: [] });
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('from A\n');
    expect(existsSync(join(repo, 'pkg'))).toBe(false);
    expect(headOf(join(repo, 'clip.mov'))).toBe('A');
    expect(readdirSync(repo).sort()).toEqual(['.git', 'a.txt', 'clip.mov']);
  });

  it('a Keep that fails halfway puts every file back', async () => {
    const { repo, d, a, b } = await twoForks();
    writeFileSync(join(repo, 'a.txt'), 'my edit\n');
    rmSync(join(a.worktree, 'a.txt'));
    mkdirSync(join(a.worktree, 'dir', 'deep'), { recursive: true });
    writeFileSync(join(a.worktree, 'dir', 'deep', 'n.txt'), 'n\n');
    writeFileSync(join(a.worktree, 'pkg', 'b.txt'), 'from A\n');
    const before = filesIn(repo);
    // The main folder's pkg cannot be written: the last step fails.
    chmodSync(join(repo, 'pkg'), 0o555);
    const r = await keepFork(d, {
      keep: sideOf(a),
      other: sideOf(b),
      live: [],
    });
    chmodSync(join(repo, 'pkg'), 0o755);
    expect(r.ok ? '' : r.error).toMatch(/^Keep failed\. Nothing was changed\./);
    expect(filesIn(repo)).toEqual(before);
    expect(await listRecoveries(repo, a.forkId)).toEqual([]);
  });

  it('a Keep whose records cannot be saved leaves no restore in the active forks', async () => {
    const { repo, d, a, b } = await twoForks();
    writeFileSync(join(a.worktree, 'a.txt'), 'from A\n');
    const r = await keepFork(
      {
        ...d,
        fs: {
          ...fs,
          writeFile: async () => {
            throw new Error('disk full');
          },
        },
      },
      { keep: sideOf(a), other: sideOf(b), live: [] },
    );
    const ref = /saved in (\S+)\.$/.exec(r.ok ? '' : r.error)?.[1] ?? '';
    expect(sh(repo, 'show', `${ref}:a.txt`)).toBe('one\n');
    expect(await listRecoveries(repo, a.forkId)).toEqual([]);
    expect(await listRecoveries(repo, b.forkId)).toEqual([]);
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
      // Discarded after it was forked from a fork that still works in its worktree.
      {
        ...base,
        forkId: 'settled',
        sourceSessionId: 'live-fork',
        sourceCwd: '/wt/1/pkg',
        worktree: '/wt/4',
        cwd: '/wt/4/pkg',
        status: 'discarded' as const,
      },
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
          session('settled', 'S'),
        ],
        stat: async () => null,
        readdir: async () => [],
        deleteSdkSession: async () => {},
        rm: async () => {},
        pruneRefs: async () => {},
        readRange: async () => '',
        forks: {
          records: () => readForks(fs, home),
          // The missing worktrees' sources are there: never reopen in one.
          exists: async (p) => !['/wt/2', '/wt/3'].includes(p),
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
    expect(by('settled')?.cwd).toBe('/r/pkg');
    expect(by('orphan')?.cwd).toBe('/r/pkg/sub');
  });

  it('keep changes nothing while a session writes or will not stop', async () => {
    const { repo, d, a, b, fork } = await twoForks();
    const c = await fork();
    writeFileSync(join(a.worktree, 'a.txt'), 'from A\n');
    const p = { keep: sideOf(a), other: sideOf(b), live: [] };
    const refused = async (over: Partial<ForkServiceDeps>, error: string) => {
      const deps = { ...d, stopProxy: vi.fn(async () => {}), ...over };
      expect(await keepFork(deps, p)).toEqual({ ok: false, error });
      return deps;
    };
    // The page said idle: the computer asks the proxies itself.
    const busy = await refused(
      { busy: async () => [b.forkId] },
      'Wait for both to finish',
    );
    expect(busy.stopProxy).not.toHaveBeenCalled();
    // The original works in the main folder; another active fork does not.
    const asked = vi.fn(async (ids: string[]) =>
      ids.filter((id) => id === SRC || id === c.forkId),
    );
    await refused({ busy: asked }, 'Wait for the original to finish');
    expect(asked).toHaveBeenCalledWith([a.forkId, b.forkId, SRC]);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await refused(
      {
        stopProxy: async () => {
          throw new Error('no answer');
        },
      },
      'A session did not stop, so nothing was changed. Try again.',
    );
    err.mockRestore();
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('one\n');
    expect(sh(repo, 'for-each-ref')).not.toContain('recovery-');
    expect((await listForks(d)).every((r) => r.status === 'active')).toBe(true);
    // None of these left the repo locked.
    expect(await keepFork(d, p)).toMatchObject({ ok: true });
  });

  it('a deleted session cannot be kept', async () => {
    const { repo, d, a } = await twoForks();
    const gone = { ...d, sessionExists: async () => false };
    const src = { sessionId: SRC, cwd: repo };
    const cmp = await compareForks(gone, { a: src, b: sideOf(a) });
    expect('error' in cmp ? cmp.error : cmp.a.gone).toBe(true);
    expect(
      await keepFork(gone, { keep: src, other: sideOf(a), live: [] }),
    ).toMatchObject({ ok: false });
    expect(existsSync(a.worktree)).toBe(true);
  });

  it('a kept fork can be forked from a link that names its old folder', async () => {
    const { repo, d, a, b, fork } = await twoForks();
    await keepFork(d, { keep: sideOf(a), other: sideOf(b), live: [] });
    const again = await fork(a);
    expect(again).toMatchObject({ sourceCwd: repo, repoRoot: repo });
  });

  it('a fork from the start is deleted by its id, also before its first message', async () => {
    const { d, home } = await twoForks();
    const id = '0a1b2c3d-1111-2222-3333-444455556666';
    const make = async () => {
      const r = await createFork(
        {
          ...d,
          forkerFor: () => fakeForker(async () => ({ sessionId: id })),
        },
        {
          harness: 'claude',
          sessionId: SRC,
          cwd: (await listForks(d))[0]?.repoRoot ?? '',
          turn: 0,
          title: 't',
        },
      );
      if (!r.ok) throw new Error(r.error);
      return r.record;
    };
    const del = async (sdk: (id: string, cwd?: string) => Promise<void>) => {
      const deleteSdkSession = vi.fn(sdk);
      const pruneRefs = vi.fn(async () => {});
      const rec = await make();
      const run = deleteClaudeSession(
        {
          home: '/h',
          listSessions: async () => [],
          stat: async () => null,
          readdir: async () => [],
          deleteSdkSession,
          rm: async () => {},
          pruneRefs,
          readRange: async () => '',
        },
        d,
        { sessionId: id, cwd: rec.cwd, live: [] },
      );
      return { run, deleteSdkSession, pruneRefs, rec };
    };
    const notThere = (dir?: string) =>
      new Error(
        dir !== undefined
          ? `Session ${id} not found in project directory for ${dir}`
          : `Session ${id} not found in any project directory`,
      );
    const elsewhere = await del(async (_id, dir) => {
      if (dir !== undefined) throw notThere(dir);
    });
    expect(await elsewhere.run).toEqual({ ok: true });
    expect(elsewhere.deleteSdkSession.mock.calls.at(-1)).toEqual([id]);
    expect(elsewhere.pruneRefs).toHaveBeenCalledWith(
      elsewhere.rec.repoRoot,
      id,
    );
    const never = await del(async (_id, dir) => {
      throw notThere(dir);
    });
    expect(await never.run).toEqual({ ok: true });
    expect((await readForks(fs, home)).some((r) => r.forkId === id)).toBe(
      false,
    );
    // Any other failure is one: the fork and its record stay.
    const broken = await del(async () => {
      throw new Error('EACCES');
    });
    await expect(broken.run).rejects.toThrow('EACCES');
    expect(existsSync(broken.rec.worktree)).toBe(true);
  });

  it('a failed Codex fork deletes the copied thread', async () => {
    const repo = mkRepo();
    const d = makeDeps(tmp('ugly-code-home-'), {
      fs: {
        ...fs,
        writeFile: async () => {
          throw new Error('disk full');
        },
      },
      forkerFor: () => ({
        harness: 'codex',
        fork: async () => ({ sessionId: 'thread-1' }),
      }),
    });
    expect(
      await createFork(d, {
        harness: 'codex',
        sessionId: SRC,
        cwd: repo,
        turn: 1,
        title: 'x',
      }),
    ).toEqual({ ok: false, error: 'Could not fork: disk full' });
    expect(d.deleteConversation).toHaveBeenCalledWith({
      harness: 'codex',
      sessionId: 'thread-1',
      cwd: repo,
    });
  });

  it('forkStore leaves out one bad record, keeps the rest and never loses it', async () => {
    const { d, home, a } = await twoForks();
    const path = forksPath(home);
    const bad = { forkId: 'odd', status: 'paused' };
    const file = z.object({ v: z.number(), forks: z.array(z.unknown()) });
    const now = file.parse(JSON.parse(readFileSync(path, 'utf8')));
    const raw = JSON.stringify({ v: 1, forks: [bad, ...now.forks] });
    writeFileSync(path, raw);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await listForks(d)).toHaveLength(2);
    expect(await listForks(d)).toHaveLength(2);
    expect(err).toHaveBeenCalledTimes(1);
    expect(readFileSync(path, 'utf8')).toBe(raw);
    await forgetFork(d, a);
    expect(
      file.parse(JSON.parse(readFileSync(path, 'utf8'))).forks,
    ).toContainEqual(bad);

    // A session's proxy only reads: a file it cannot parse stays where it is.
    writeFileSync(path, '{ not json');
    expect(await readForks(fs, home, { repair: false })).toEqual([]);
    expect(readFileSync(path, 'utf8')).toBe('{ not json');
    expect(existsSync(`${path}.bak`)).toBe(false);
    err.mockRestore();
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
