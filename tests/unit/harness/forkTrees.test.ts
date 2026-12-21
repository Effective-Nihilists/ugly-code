import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNodeUglyNative } from 'ugly-app/native';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  addForkWorktree,
  diffTrees,
  forkBase,
  forkBaseRef,
  keepSide,
  removeForkWorktree,
  repoRootOf,
  sideStats,
  treeOf,
} from '../../../client/harness/git/forkTrees';
import {
  listRecoveries,
  restoreRecovery,
  takeTurnEndSnapshot,
  takeTurnSnapshot,
} from '../../../client/harness/git/turnSnapshots';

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

function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function tmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function mkRepo(): string {
  const dir = tmp('ugly-code-fork-');
  sh(dir, 'init', '-q');
  sh(dir, 'config', 'user.email', 'test@example.com');
  sh(dir, 'config', 'user.name', 'Test');
  writeFileSync(
    join(dir, '.gitignore'),
    'ignored.txt\n.claude/settings.local.json\n',
  );
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  writeFileSync(join(dir, 'b.txt'), 'bee\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

function read(p: string): string {
  return readFileSync(p, 'utf8');
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('fork trees', () => {
  it('repoRootOf finds the top level and is null outside a repo', async () => {
    const repo = mkRepo();
    mkdirSync(join(repo, 'sub'));
    expect(await repoRootOf(join(repo, 'sub'))).toBe(
      sh(repo, 'rev-parse', '--show-toplevel').trim(),
    );
    expect(await repoRootOf(tmp('ugly-code-norepo-'))).toBeNull();
  });

  it('forkBase uses the turn-end ref', async () => {
    const repo = mkRepo();
    await takeTurnSnapshot(repo, 's1', 1);
    writeFileSync(join(repo, 'a.txt'), 'turn one\n');
    await takeTurnEndSnapshot(repo, 's1', 1);
    writeFileSync(join(repo, 'a.txt'), 'later\n');
    const b = await forkBase(repo, 's1', 1);
    expect(b.isTurnEnd).toBe(true);
    expect(b.commit).toBe(
      sh(repo, 'rev-parse', 'refs/ugly-code/s1/turn-1-end').trim(),
    );
    expect(sh(repo, 'show', `${b.commit}:a.txt`)).toBe('turn one\n');
  });

  it('forkBase snapshots now without one (isTurnEnd false)', async () => {
    const repo = mkRepo();
    writeFileSync(join(repo, 'a.txt'), 'now\n');
    const b = await forkBase(repo, 's1', 3);
    expect(b.isTurnEnd).toBe(false);
    expect(sh(repo, 'show', `${b.commit}:a.txt`)).toBe('now\n');
  });

  it('worktree has untracked files of the base', async () => {
    const repo = mkRepo();
    writeFileSync(join(repo, 'untracked.txt'), 'u\n');
    writeFileSync(join(repo, 'ignored.txt'), 'secret\n');
    const b = await forkBase(repo, 's1', 1);
    const wt = join(tmp('ugly-code-forks-'), 'f1');
    await addForkWorktree(repo, wt, b.commit, 'f1');
    expect(read(join(wt, 'untracked.txt'))).toBe('u\n');
    expect(existsSync(join(wt, 'ignored.txt'))).toBe(false);
    expect(sh(repo, 'rev-parse', forkBaseRef('f1')).trim()).toBe(b.commit);
  });

  it('addForkWorktree leaves git status of the repo clean', async () => {
    const repo = mkRepo();
    mkdirSync(join(repo, '.claude'));
    writeFileSync(join(repo, '.claude', 'settings.local.json'), '{"x":1}\n');
    const head = sh(repo, 'rev-parse', 'HEAD');
    const branches = sh(repo, 'branch', '--list');
    expect(sh(repo, 'status', '--porcelain')).toBe('');
    const b = await forkBase(repo, 's1', 1);
    const wt = join(tmp('ugly-code-forks-'), 'f1');
    await addForkWorktree(repo, wt, b.commit, 'f1');
    writeFileSync(join(wt, 'a.txt'), 'fork edit\n');
    expect(sh(repo, 'status', '--porcelain')).toBe('');
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(sh(repo, 'branch', '--list')).toBe(branches);
    expect(read(join(wt, '.claude', 'settings.local.json'))).toBe('{"x":1}\n');
    expect(sh(wt, 'status', '--porcelain')).toBe(' M a.txt\n');
  });

  it('sideStats counts added modified deleted', async () => {
    const repo = mkRepo();
    const b = await forkBase(repo, 's1', 1);
    const wt = join(tmp('ugly-code-forks-'), 'f1');
    await addForkWorktree(repo, wt, b.commit, 'f1');
    writeFileSync(join(wt, 'a.txt'), 'one\ntwo\nthree\n');
    writeFileSync(join(wt, 'new file.txt'), 'n\n');
    writeFileSync(join(wt, 'bin.dat'), Buffer.from([0, 1, 2, 0, 3]));
    rmSync(join(wt, 'b.txt'));
    const files = await sideStats(repo, b.commit, await treeOf(wt), wt);
    const by = new Map(files.map((f) => [f.path, f]));
    expect(by.get('a.txt')).toMatchObject({
      kind: 'modified',
      added: 2,
      removed: 0,
      abs: join(wt, 'a.txt'),
    });
    expect(by.get('new file.txt')).toMatchObject({
      kind: 'added',
      added: 1,
      removed: 0,
    });
    expect(by.get('b.txt')).toMatchObject({
      kind: 'deleted',
      added: 0,
      removed: 1,
    });
    expect(by.get('bin.dat')).toMatchObject({
      kind: 'added',
      added: 0,
      removed: 0,
    });
    expect(files).toHaveLength(4);
  });

  it("diffTrees shows b's change against a", async () => {
    const repo = mkRepo();
    const b = await forkBase(repo, 's1', 1);
    const wa = join(tmp('ugly-code-forks-'), 'fa');
    const wb = join(tmp('ugly-code-forks-'), 'fb');
    await addForkWorktree(repo, wa, b.commit, 'fa');
    await addForkWorktree(repo, wb, b.commit, 'fb');
    writeFileSync(join(wb, 'a.txt'), 'from b\n');
    const d = await diffTrees(repo, await treeOf(wa), await treeOf(wb));
    expect(d.truncated).toBe(false);
    expect(d.text).toContain('-one');
    expect(d.text).toContain('+from b');
  });

  it('keepSide copies spaced paths and deletes removed ones', async () => {
    const repo = mkRepo();
    writeFileSync(join(repo, 'c.txt'), 'see\n');
    const b = await forkBase(repo, 's1', 1);
    const wa = join(tmp('ugly-code-forks-'), 'fa');
    const wb = join(tmp('ugly-code-forks-'), 'fb');
    await addForkWorktree(repo, wa, b.commit, 'fa');
    await addForkWorktree(repo, wb, b.commit, 'fb');
    mkdirSync(join(wa, 'my dir'));
    writeFileSync(join(wa, 'my dir', 'spaced name.txt'), 'kept\n');
    rmSync(join(wa, 'b.txt'));
    writeFileSync(join(wb, 'c.txt'), 'other side\n');
    writeFileSync(join(repo, 'untouched.txt'), 'mine\n');
    const r = await keepSide({
      repo,
      base: b.commit,
      keepTree: await treeOf(wa),
      otherTree: await treeOf(wb),
      mainDir: repo,
      sessionId: 's1',
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(read(join(repo, 'my dir', 'spaced name.txt'))).toBe('kept\n');
    expect(existsSync(join(repo, 'b.txt'))).toBe(false);
    // c.txt changed only on the other side: back to A's (the base) version.
    expect(read(join(repo, 'c.txt'))).toBe('see\n');
    expect(read(join(repo, 'untouched.txt'))).toBe('mine\n');
    expect(r.deleted).toEqual(['b.txt']);
    expect([...r.written].sort()).toEqual(['c.txt', 'my dir/spaced name.txt']);
  });

  it('keepSide records a recovery point that restores the replaced files', async () => {
    const repo = mkRepo();
    const b = await forkBase(repo, 's1', 1);
    const wa = join(tmp('ugly-code-forks-'), 'fa');
    const wb = join(tmp('ugly-code-forks-'), 'fb');
    await addForkWorktree(repo, wa, b.commit, 'fa');
    await addForkWorktree(repo, wb, b.commit, 'fb');
    writeFileSync(join(wa, 'a.txt'), 'A\n');
    writeFileSync(join(repo, 'a.txt'), 'my own edit\n');
    const r = await keepSide({
      repo,
      base: b.commit,
      keepTree: await treeOf(wa),
      otherTree: await treeOf(wb),
      mainDir: repo,
      sessionId: 'kept-session',
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(read(join(repo, 'a.txt'))).toBe('A\n');
    const recs = await listRecoveries(repo, 'kept-session');
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({
      ref: r.recoveryRef,
      kind: 'restore',
      paths: ['a.txt'],
    });
    await restoreRecovery(repo, 'kept-session', r.recoveryRef);
    expect(read(join(repo, 'a.txt'))).toBe('my own edit\n');
  });

  it('removeForkWorktree twice does not throw', async () => {
    const repo = mkRepo();
    const b = await forkBase(repo, 's1', 1);
    const wt = join(tmp('ugly-code-forks-'), 'f1');
    await addForkWorktree(repo, wt, b.commit, 'f1');
    writeFileSync(join(wt, 'dirty.txt'), 'x\n');
    await removeForkWorktree(repo, wt);
    expect(existsSync(wt)).toBe(false);
    await expect(removeForkWorktree(repo, wt)).resolves.toBeUndefined();
    expect(sh(repo, 'worktree', 'list', '--porcelain')).not.toContain(wt);
    // The base ref stays until the session is deleted.
    expect(sh(repo, 'rev-parse', forkBaseRef('f1')).trim()).toBe(b.commit);
  });
  it('keepSide deletes a file with a space in its name', async () => {
    const repo = mkRepo();
    writeFileSync(join(repo, 'old notes.txt'), 'bye\n');
    const b = await forkBase(repo, 's1', 1);
    const wa = join(tmp('ugly-code-forks-'), 'fa');
    const wb = join(tmp('ugly-code-forks-'), 'fb');
    await addForkWorktree(repo, wa, b.commit, 'fa');
    await addForkWorktree(repo, wb, b.commit, 'fb');
    rmSync(join(wa, 'old notes.txt'));
    const r = await keepSide({
      repo,
      base: b.commit,
      keepTree: await treeOf(wa),
      otherTree: await treeOf(wb),
      mainDir: repo,
      sessionId: 's1',
    });
    expect(r.ok && r.deleted).toEqual(['old notes.txt']);
    expect(existsSync(join(repo, 'old notes.txt'))).toBe(false);
  });

  it('keepSide reports a skipped nested repo', async () => {
    const repo = mkRepo();
    const b = await forkBase(repo, 's1', 1);
    const wa = join(tmp('ugly-code-forks-'), 'fa');
    const wb = join(tmp('ugly-code-forks-'), 'fb');
    await addForkWorktree(repo, wa, b.commit, 'fa');
    await addForkWorktree(repo, wb, b.commit, 'fb');
    const inner = join(wa, 'inner');
    mkdirSync(inner);
    sh(inner, 'init', '-q');
    sh(inner, 'config', 'user.email', 'test@example.com');
    sh(inner, 'config', 'user.name', 'Test');
    writeFileSync(join(inner, 'x.txt'), 'x\n');
    sh(inner, 'add', '.');
    sh(inner, 'commit', '-q', '-m', 'inner');
    writeFileSync(join(wa, 'a.txt'), 'A\n');
    const r = await keepSide({
      repo,
      base: b.commit,
      keepTree: await treeOf(wa),
      otherTree: await treeOf(wb),
      mainDir: repo,
      sessionId: 's1',
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.skipped).toEqual([{ path: 'inner', reason: 'nested-repo' }]);
    expect(r.written).toEqual(['a.txt']);
    expect(existsSync(join(repo, 'inner'))).toBe(false);
  });

  it('addForkWorktree removes the worktree when pinning the base fails', async () => {
    const repo = mkRepo();
    const b = await forkBase(repo, 's1', 1);
    const wt = join(tmp('ugly-code-forks-'), 'bad');
    // '..' makes the fork-base ref name invalid, so update-ref fails.
    await expect(
      addForkWorktree(repo, wt, b.commit, 'bad..id'),
    ).rejects.toThrow();
    expect(existsSync(wt)).toBe(false);
    expect(sh(repo, 'worktree', 'list', '--porcelain')).not.toContain('/bad\n');
  });

  it('removeForkWorktree throws when the worktree stays registered', async () => {
    const repo = mkRepo();
    const b = await forkBase(repo, 's1', 1);
    const wt = join(tmp('ugly-code-forks-'), 'f1');
    await addForkWorktree(repo, wt, b.commit, 'f1');
    // A doubly locked worktree survives a single --force.
    sh(repo, 'worktree', 'lock', wt);
    await expect(removeForkWorktree(repo, wt)).rejects.toThrow(
      /Could not remove/,
    );
    sh(repo, 'worktree', 'unlock', wt);
    await removeForkWorktree(repo, wt);
  });
});
