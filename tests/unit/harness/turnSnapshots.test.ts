import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNodeUglyNative } from 'ugly-app/native';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import {
  changedSinceFirstSnapshot,
  diffForScope,
  listRecoveries,
  listTurnEnds,
  listTurnSnapshots,
  pruneSessionRefs,
  RefExistsError,
  restoreRecovery,
  restoreTurn,
  takeTurnEndSnapshot,
  takeTurnSnapshot,
  turnChangedPaths,
  turnRef,
  undoPreview,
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

function mkRepo(commit: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), 'ugly-code-snap-'));
  dirs.push(dir);
  sh(dir, 'init', '-q');
  sh(dir, 'config', 'user.email', 'test@example.com');
  sh(dir, 'config', 'user.name', 'Test');
  writeFileSync(join(dir, '.gitignore'), 'ignored.txt\n');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  if (commit) {
    sh(dir, 'add', '.');
    sh(dir, 'commit', '-q', '-m', 'init');
  }
  return dir;
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('turn snapshots', () => {
  let repo: string;
  beforeEach(() => {
    repo = mkRepo(true);
  });

  it('turnRef has the documented format', () => {
    expect(turnRef('s1', 3)).toBe('refs/ugly-code/s1/turn-3');
  });

  it('snapshot captures untracked non-ignored files and skips .gitignored ones', async () => {
    writeFileSync(join(repo, 'new.txt'), 'new\n');
    writeFileSync(join(repo, 'ignored.txt'), 'secret\n');
    const sha = await takeTurnSnapshot(repo, 's1', 1);
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    const files = sh(
      repo,
      'ls-tree',
      '-r',
      '--name-only',
      turnRef('s1', 1),
    ).split('\n');
    expect(files).toContain('new.txt');
    expect(files).toContain('a.txt');
    expect(files).not.toContain('ignored.txt');
  });

  it('snapshot leaves git status and the real index untouched', async () => {
    writeFileSync(join(repo, 'new.txt'), 'new\n');
    writeFileSync(join(repo, 'a.txt'), 'changed\n');
    sh(repo, 'add', 'a.txt');
    const before = [
      sh(repo, 'status', '--porcelain'),
      sh(repo, 'diff', '--cached'),
    ];
    await takeTurnSnapshot(repo, 's1', 1);
    expect([
      sh(repo, 'status', '--porcelain'),
      sh(repo, 'diff', '--cached'),
    ]).toEqual(before);
  });

  it('no refs appear under refs/heads', async () => {
    const heads = sh(repo, 'for-each-ref', 'refs/heads');
    await takeTurnSnapshot(repo, 's1', 1);
    expect(sh(repo, 'for-each-ref', 'refs/heads')).toBe(heads);
    expect(sh(repo, 'for-each-ref', 'refs/ugly-code')).toContain(
      'refs/ugly-code/s1/turn-1',
    );
  });

  it('lists turn snapshots ascending and per session', async () => {
    await takeTurnSnapshot(repo, 's1', 10);
    await takeTurnSnapshot(repo, 's1', 2);
    await takeTurnSnapshot(repo, 's2', 5);
    expect(await listTurnSnapshots(repo, 's1')).toEqual([2, 10]);
  });

  it('lastTurn diff shows only changes after the last snapshot', async () => {
    writeFileSync(join(repo, 'a.txt'), 'two\n');
    await takeTurnSnapshot(repo, 's1', 1);
    writeFileSync(join(repo, 'b.txt'), 'bee\n');
    const diff = await diffForScope(repo, 's1', { kind: 'lastTurn' });
    expect(diff).toContain('b.txt');
    expect(diff).not.toContain('a.txt');
  });

  it('turn diff spans turn-n to turn-(n+1), or to the working tree for the last', async () => {
    await takeTurnSnapshot(repo, 's1', 1);
    writeFileSync(join(repo, 'b.txt'), 'bee\n');
    await takeTurnSnapshot(repo, 's1', 2);
    writeFileSync(join(repo, 'c.txt'), 'sea\n');
    const d1 = await diffForScope(repo, 's1', { kind: 'turn', turn: 1 });
    expect(d1).toContain('b.txt');
    expect(d1).not.toContain('c.txt');
    const d2 = await diffForScope(repo, 's1', { kind: 'turn', turn: 2 });
    expect(d2).toContain('c.txt');
    expect(d2).not.toContain('b.txt');
  });

  it('session diff spans from the first snapshot', async () => {
    await takeTurnSnapshot(repo, 's1', 1);
    writeFileSync(join(repo, 'b.txt'), 'bee\n');
    await takeTurnSnapshot(repo, 's1', 2);
    writeFileSync(join(repo, 'c.txt'), 'sea\n');
    const diff = await diffForScope(repo, 's1', { kind: 'session' });
    expect(diff).toContain('b.txt');
    expect(diff).toContain('c.txt');
  });

  it('uncommitted diff is the working tree (with untracked) vs HEAD', async () => {
    writeFileSync(join(repo, 'a.txt'), 'edited\n');
    writeFileSync(join(repo, 'u.txt'), 'untracked\n');
    writeFileSync(join(repo, 'ignored.txt'), 'x\n');
    const diff = await diffForScope(repo, 's1', { kind: 'uncommitted' });
    expect(diff).toContain('a.txt');
    expect(diff).toContain('u.txt');
    expect(diff).not.toContain('ignored.txt');
  });

  it('written diff is only the files the session wrote, uncommitted, new ones included', async () => {
    writeFileSync(join(repo, 'b.txt'), 'bee\n');
    sh(repo, 'add', 'b.txt');
    sh(repo, 'commit', '-q', '-m', 'two');
    writeFileSync(join(repo, 'a.txt'), 'mine\n');
    writeFileSync(join(repo, 'b.txt'), 'someone else\n');
    writeFileSync(join(repo, 'new.txt'), 'new\n');
    writeFileSync(join(repo, 'other.txt'), 'not mine\n');
    const diff = await diffForScope(repo, 's1', {
      kind: 'written',
      // tmpdir() is a symlink on macOS: the paths need not match git's real top.
      paths: [join(repo, 'a.txt'), join(repo, 'new.txt'), '/elsewhere/x.ts'],
    });
    expect(diff).toContain('a.txt');
    expect(diff).toContain('new.txt');
    expect(diff).not.toContain('b.txt');
    expect(diff).not.toContain('other.txt');
    // A pathspec-looking name stays literal.
    expect(
      await diffForScope(repo, 's1', {
        kind: 'written',
        paths: [join(repo, '*.txt')],
      }),
    ).toBe('');
  });

  it('written diff is empty when the session wrote nothing in this repo', async () => {
    writeFileSync(join(repo, 'a.txt'), 'someone else\n');
    expect(await diffForScope(repo, 's1', { kind: 'written', paths: [] })).toBe(
      '',
    );
    expect(
      await diffForScope(repo, 's1', {
        kind: 'written',
        paths: ['/elsewhere/a.txt'],
      }),
    ).toBe('');
  });

  it('commit diff is the commit against its first parent, including a root commit', async () => {
    const root = sh(repo, 'rev-parse', 'HEAD').trim();
    writeFileSync(join(repo, 'b.txt'), 'bee\n');
    sh(repo, 'add', 'b.txt');
    sh(repo, 'commit', '-q', '-m', 'two');
    const head = sh(repo, 'rev-parse', 'HEAD').trim();
    const d = await diffForScope(repo, 's1', { kind: 'commit', sha: head });
    expect(d).toContain('b.txt');
    expect(d).not.toContain('a.txt');
    const dRoot = await diffForScope(repo, 's1', { kind: 'commit', sha: root });
    expect(dRoot).toContain('a.txt');
  });

  it('snapshots a repo with no commits', async () => {
    const empty = mkRepo(false);
    const sha = await takeTurnSnapshot(empty, 's1', 1);
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    writeFileSync(join(empty, 'z.txt'), 'z\n');
    expect(await diffForScope(empty, 's1', { kind: 'lastTurn' })).toContain(
      'z.txt',
    );
    expect(await diffForScope(empty, 's1', { kind: 'uncommitted' })).toContain(
      'a.txt',
    );
  });

  it('returns null outside a git repo', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'ugly-code-plain-'));
    dirs.push(plain);
    expect(await takeTurnSnapshot(plain, 's1', 1)).toBeNull();
    expect(await diffForScope(plain, 's1', { kind: 'uncommitted' })).toBeNull();
    expect(await listTurnSnapshots(plain, 's1')).toEqual([]);
    await expect(restoreTurn(plain, 's1', 1)).rejects.toThrow(/git repo/i);
  });

  it('commit scope rejects a sha that is not hex, so it never reaches git argv', async () => {
    expect(
      await diffForScope(repo, 's1', {
        kind: 'commit',
        sha: '--output=/tmp/x',
      }),
    ).toBeNull();
    expect(
      await diffForScope(repo, 's1', { kind: 'commit', sha: 'HEAD' }),
    ).toBeNull();
  });
});

describe('turn-scoped undo and refs', () => {
  let repo: string;
  beforeEach(() => {
    repo = mkRepo(true);
  });

  /** One finished turn: snapshot, `edit()` (Claude's work), end snapshot. */
  async function turn(n: number, edit: () => void): Promise<void> {
    await takeTurnSnapshot(repo, 's1', n);
    edit();
    await takeTurnEndSnapshot(repo, 's1', n);
  }

  it('listTurnEnds lists only turns with an end ref, with absolute paths', async () => {
    await turn(1, () => writeFileSync(join(repo, 'one.txt'), 'one\n'));
    await takeTurnSnapshot(repo, 's1', 2);
    await turn(3, () => writeFileSync(join(repo, 'three.txt'), 'three\n'));
    const ends = await listTurnEnds(repo, 's1');
    expect(ends.map((e) => e.turn)).toEqual([1, 3]);
    for (const e of ends)
      for (const p of e.paths) expect(p.startsWith('/')).toBe(true);
    expect(ends[0]?.paths.map((p) => p.slice(p.lastIndexOf('/') + 1))).toEqual([
      'one.txt',
    ]);
    expect(await listTurnEnds(repo, 'other')).toEqual([]);
  });

  it('refuses to overwrite an existing turn ref', async () => {
    await takeTurnSnapshot(repo, 's1', 1);
    const first = sh(repo, 'rev-parse', turnRef('s1', 1)).trim();
    writeFileSync(join(repo, 'a.txt'), 'changed\n');
    await expect(takeTurnSnapshot(repo, 's1', 1)).rejects.toBeInstanceOf(
      RefExistsError,
    );
    expect(sh(repo, 'rev-parse', turnRef('s1', 1)).trim()).toBe(first);
  });

  it('a snapshot that times out writes no ref, even after git finishes', async () => {
    expect(await takeTurnSnapshot(repo, 's1', 1, { timeoutMs: 0 })).toBeNull();
    await new Promise((r) => setTimeout(r, 600));
    expect(await listTurnSnapshots(repo, 's1')).toEqual([]);
  });

  it('leaves big untracked files out of a snapshot', async () => {
    writeFileSync(join(repo, 'big.bin'), 'x'.repeat(64));
    writeFileSync(join(repo, 'small.txt'), 's\n');
    await takeTurnSnapshot(repo, 's1', 1, { maxUntrackedBytes: 32 });
    const files = sh(repo, 'ls-tree', '-r', '--name-only', turnRef('s1', 1));
    expect(files).toContain('small.txt');
    expect(files).not.toContain('big.bin');
  });

  it('last turn ends at turn-n-end, so later user edits stay out of it', async () => {
    await turn(1, () => writeFileSync(join(repo, 'claude.txt'), 'c\n'));
    writeFileSync(join(repo, 'mine.txt'), 'user edit after the turn\n');
    const last = await diffForScope(repo, 's1', { kind: 'lastTurn' });
    expect(last).toContain('claude.txt');
    expect(last).not.toContain('mine.txt');
    expect(await diffForScope(repo, 's1', { kind: 'uncommitted' })).toContain(
      'mine.txt',
    );
    expect(
      (await turnChangedPaths(repo, 's1', 1))?.map((p) =>
        p.slice(p.lastIndexOf('/') + 1),
      ),
    ).toEqual(['claude.txt']);
  });

  it('undo of turn 2 touches only turn 2 paths; later turns, user edits and other sessions stay', async () => {
    await turn(1, () => writeFileSync(join(repo, 't1.txt'), 'one\n'));
    await turn(2, () => {
      writeFileSync(join(repo, 'a.txt'), 'turn two\n');
      writeFileSync(join(repo, 't2.txt'), 'two\n');
    });
    await turn(3, () => {
      mkdirSync(join(repo, 'later'));
      writeFileSync(join(repo, 'later', 'x.txt'), 'x\n');
      mkdirSync(join(repo, 'nested'));
      sh(join(repo, 'nested'), 'init', '-q');
      writeFileSync(join(repo, 'nested', 'n.txt'), 'n\n');
      sh(join(repo, 'nested'), 'add', '.');
      sh(
        join(repo, 'nested'),
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@e',
        'commit',
        '-q',
        '-m',
        'n',
      );
    });
    writeFileSync(join(repo, 'user.txt'), 'mine\n');
    const preview = await undoPreview(repo, 's1', 2);
    expect(
      preview.files.map((f) => [f.path, f.action, f.changedLater]).sort(),
    ).toEqual([
      ['a.txt', 'restore', false],
      ['t2.txt', 'delete', false],
    ]);
    const r = await restoreTurn(repo, 's1', 2, 1234);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('one\n');
    expect(existsSync(join(repo, 't2.txt'))).toBe(false);
    expect(readFileSync(join(repo, 't1.txt'), 'utf8')).toBe('one\n');
    expect(readFileSync(join(repo, 'later', 'x.txt'), 'utf8')).toBe('x\n');
    expect(existsSync(join(repo, 'nested', '.git'))).toBe(true);
    expect(readFileSync(join(repo, 'user.txt'), 'utf8')).toBe('mine\n');
    expect(r.recoveryRef).toBe('refs/ugly-code/s1/recovery-1234');
    expect(sh(repo, 'show', `${r.recoveryRef}:t2.txt`)).toBe('two\n');
    // A nested repository the turn created is never deleted by undo.
    const r3 = await restoreTurn(repo, 's1', 3, 1235);
    expect(r3.skipped).toEqual([{ path: 'nested', reason: 'nested-repo' }]);
    expect(existsSync(join(repo, 'nested', 'n.txt'))).toBe(true);
    expect(existsSync(join(repo, 'later'))).toBe(false);
  });

  it('a second undo never overwrites the first recovery ref, and restore puts the paths back', async () => {
    await turn(1, () => writeFileSync(join(repo, 'a.txt'), 'claude\n'));
    const r1 = await restoreTurn(repo, 's1', 1, 5000);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('one\n');
    writeFileSync(join(repo, 'a.txt'), 'claude\n');
    const r2 = await restoreTurn(repo, 's1', 1, 5000);
    expect(r2.recoveryRef).not.toBe(r1.recoveryRef);
    const recs = await listRecoveries(repo, 's1');
    expect(recs.map((x) => x.ref).sort()).toEqual(
      [r1.recoveryRef, r2.recoveryRef].sort(),
    );
    expect(recs[0]?.paths).toEqual(['a.txt']);
    writeFileSync(join(repo, 'other.txt'), 'untouched\n');
    await restoreRecovery(repo, 's1', r1.recoveryRef, 6000);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('claude\n');
    expect(readFileSync(join(repo, 'other.txt'), 'utf8')).toBe('untouched\n');
  });

  it('undo marks a path the user changed after the turn, and restores a deleted file', async () => {
    await turn(1, () => rmSync(join(repo, 'a.txt')));
    await turn(2, () => writeFileSync(join(repo, 'b.txt'), 'b\n'));
    writeFileSync(join(repo, 'b.txt'), 'user changed it\n');
    const p2 = await undoPreview(repo, 's1', 2);
    expect(p2.files).toEqual([
      { path: 'b.txt', action: 'delete', changedLater: true, byTurn: true },
    ]);
    await restoreTurn(repo, 's1', 1);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('one\n');
    await expect(restoreTurn(repo, 's1', 9)).rejects.toThrow(/turn 9/);
  });

  it('undo handles a file replaced by a directory in the turn', async () => {
    writeFileSync(join(repo, 'foo'), 'file\n');
    await turn(1, () => {
      rmSync(join(repo, 'foo'));
      mkdirSync(join(repo, 'foo'));
      writeFileSync(join(repo, 'foo', 'bar'), 'bar\n');
    });
    await restoreTurn(repo, 's1', 1);
    expect(readFileSync(join(repo, 'foo'), 'utf8')).toBe('file\n');
  });

  it('undo never wipes a folder standing where a restored file goes (nested repo + ignored file)', async () => {
    writeFileSync(join(repo, '.gitignore'), 'ignored.txt\nbuild.log\n');
    writeFileSync(join(repo, 'foo'), 'file\n');
    await turn(1, () => {
      rmSync(join(repo, 'foo'));
      mkdirSync(join(repo, 'foo', 'nested'), { recursive: true });
      sh(join(repo, 'foo', 'nested'), 'init', '-q');
      writeFileSync(join(repo, 'foo', 'nested', 'n.txt'), 'n\n');
      sh(join(repo, 'foo', 'nested'), 'add', '.');
      sh(
        join(repo, 'foo', 'nested'),
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@e',
        'commit',
        '-q',
        '-m',
        'n',
      );
      writeFileSync(join(repo, 'foo', 'build.log'), 'log\n');
    });
    const preview = await undoPreview(repo, 's1', 1);
    expect(preview.skipped).toContainEqual({
      path: 'foo/nested',
      reason: 'nested-repo',
    });
    expect(preview.skipped).toContainEqual({
      path: 'foo',
      reason: 'directory-in-the-way',
    });
    expect(preview.files.map((f) => f.path)).not.toContain('foo');
    const r = await restoreTurn(repo, 's1', 1, 777);
    expect(r.skipped).toContainEqual({
      path: 'foo',
      reason: 'directory-in-the-way',
    });
    expect(r.restored).not.toContain('foo');
    expect(existsSync(join(repo, 'foo', 'nested', '.git'))).toBe(true);
    expect(readFileSync(join(repo, 'foo', 'nested', 'n.txt'), 'utf8')).toBe(
      'n\n',
    );
    expect(readFileSync(join(repo, 'foo', 'build.log'), 'utf8')).toBe('log\n');
  });

  it('restoring a recovery never wipes a folder that now stands where a file goes', async () => {
    await turn(1, () => writeFileSync(join(repo, 'a.txt'), 'claude\n'));
    const r1 = await restoreTurn(repo, 's1', 1, 5000);
    rmSync(join(repo, 'a.txt'));
    mkdirSync(join(repo, 'a.txt'));
    writeFileSync(join(repo, 'a.txt', 'keep.txt'), 'mine\n');
    const r2 = await restoreRecovery(repo, 's1', r1.recoveryRef, 6000);
    expect(r2.skipped).toEqual([
      { path: 'a.txt', reason: 'directory-in-the-way' },
    ]);
    expect(readFileSync(join(repo, 'a.txt', 'keep.txt'), 'utf8')).toBe(
      'mine\n',
    );
  });

  it('undo never deletes through a symlinked folder', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'ugly-code-outside-'));
    dirs.push(outside);
    writeFileSync(join(outside, 'x.txt'), 'outside\n');
    await turn(1, () => {
      mkdirSync(join(repo, 'link'));
      writeFileSync(join(repo, 'link', 'x.txt'), 'x\n');
    });
    rmSync(join(repo, 'link'), { recursive: true });
    symlinkSync(outside, join(repo, 'link'));
    const preview = await undoPreview(repo, 's1', 1);
    expect(preview.skipped).toEqual([
      { path: 'link/x.txt', reason: 'symlink-in-path' },
    ]);
    const r = await restoreTurn(repo, 's1', 1);
    expect(r.deleted).toEqual([]);
    expect(r.skipped).toEqual([
      { path: 'link/x.txt', reason: 'symlink-in-path' },
    ]);
    expect(readFileSync(join(outside, 'x.txt'), 'utf8')).toBe('outside\n');
  });

  it('preview says "added since" when the turn may not have created the file', async () => {
    // Un-ignored by the turn's .gitignore change: it may have been on disk before.
    writeFileSync(join(repo, 'ignored.txt'), 'old ignored file\n');
    await turn(1, () => {
      writeFileSync(join(repo, '.gitignore'), '');
      writeFileSync(join(repo, 'made.txt'), 'm\n');
    });
    const p1 = await undoPreview(repo, 's1', 1);
    const by = Object.fromEntries(p1.files.map((f) => [f.path, f.byTurn]));
    expect(by).toEqual({
      '.gitignore': true,
      'ignored.txt': false,
      'made.txt': true,
    });
    // No end snapshot: the end point is the working tree, so the user may have made it.
    await takeTurnSnapshot(repo, 's1', 2);
    writeFileSync(join(repo, 'later.txt'), 'l\n');
    const p2 = await undoPreview(repo, 's1', 2);
    expect(p2.files).toEqual([
      {
        path: 'later.txt',
        action: 'delete',
        changedLater: false,
        byTurn: false,
      },
    ]);
  });

  it('changedSince lists files new or edited since the first snapshot, not older dirt', async () => {
    writeFileSync(join(repo, 'old-dirt.txt'), 'before the session\n');
    expect(await changedSinceFirstSnapshot(repo, 's1')).toBeNull();
    await turn(1, () => writeFileSync(join(repo, 'made.txt'), 'm\n'));
    writeFileSync(join(repo, 'a.txt'), 'edited\n');
    const c = await changedSinceFirstSnapshot(repo, 's1');
    const names = c?.entries
      .map((e) => [e.path.slice(e.path.lastIndexOf('/') + 1), e.change])
      .sort();
    expect(names).toEqual([
      ['a.txt', 'edited'],
      ['made.txt', 'new'],
    ]);
  });

  it('pruneSessionRefs removes every ref of the session and nothing else', async () => {
    await turn(1, () => writeFileSync(join(repo, 'a.txt'), 'x\n'));
    await restoreTurn(repo, 's1', 1);
    await takeTurnSnapshot(repo, 's2', 1);
    expect(await pruneSessionRefs(repo, 's1')).toBe(3);
    expect(sh(repo, 'for-each-ref', 'refs/ugly-code/s1')).toBe('');
    expect(sh(repo, 'for-each-ref', 'refs/ugly-code/s2')).toContain('turn-1');
  });
});
