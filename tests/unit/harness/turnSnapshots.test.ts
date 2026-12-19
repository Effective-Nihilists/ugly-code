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
  diffForScope,
  listTurnSnapshots,
  restoreTurn,
  takeTurnSnapshot,
  turnRef,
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

  it('restoreTurn puts files back to the turn-start state and deletes files created after it', async () => {
    writeFileSync(join(repo, 'a.txt'), 'turn1\n');
    await takeTurnSnapshot(repo, 's1', 1);
    writeFileSync(join(repo, 'a.txt'), 'later\n');
    mkdirSync(join(repo, 'sub'));
    writeFileSync(join(repo, 'sub', 'made.txt'), 'made\n');
    writeFileSync(join(repo, 'made2.txt'), 'made\n');
    writeFileSync(join(repo, 'ignored.txt'), 'keep me\n');
    const headBefore = sh(repo, 'rev-parse', 'HEAD');
    await restoreTurn(repo, 's1', 1);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('turn1\n');
    expect(existsSync(join(repo, 'sub', 'made.txt'))).toBe(false);
    expect(existsSync(join(repo, 'sub'))).toBe(false);
    expect(existsSync(join(repo, 'made2.txt'))).toBe(false);
    expect(readFileSync(join(repo, 'ignored.txt'), 'utf8')).toBe('keep me\n');
    expect(sh(repo, 'rev-parse', 'HEAD')).toBe(headBefore);
  });

  it('restoreTurn restores a file deleted after the snapshot and throws for a missing turn', async () => {
    await takeTurnSnapshot(repo, 's1', 1);
    rmSync(join(repo, 'a.txt'));
    await restoreTurn(repo, 's1', 1);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('one\n');
    await expect(restoreTurn(repo, 's1', 9)).rejects.toThrow(/turn 9/);
  });

  it('restoreTurn handles a file replaced by a directory and the reverse', async () => {
    writeFileSync(join(repo, 'foo'), 'file\n');
    mkdirSync(join(repo, 'dir'));
    writeFileSync(join(repo, 'dir', 'x.txt'), 'x\n');
    await takeTurnSnapshot(repo, 's1', 1);
    rmSync(join(repo, 'foo'));
    mkdirSync(join(repo, 'foo'));
    writeFileSync(join(repo, 'foo', 'bar'), 'bar\n');
    rmSync(join(repo, 'dir'), { recursive: true });
    writeFileSync(join(repo, 'dir'), 'now a file\n');
    await restoreTurn(repo, 's1', 1);
    expect(readFileSync(join(repo, 'foo'), 'utf8')).toBe('file\n');
    expect(readFileSync(join(repo, 'dir', 'x.txt'), 'utf8')).toBe('x\n');
  });

  it('restoreTurn keeps non-empty directories and records a pre-undo ref', async () => {
    mkdirSync(join(repo, 'keep'));
    writeFileSync(join(repo, 'keep', 'old.txt'), 'old\n');
    await takeTurnSnapshot(repo, 's1', 1);
    writeFileSync(join(repo, 'keep', 'new.txt'), 'new\n');
    writeFileSync(join(repo, 'a.txt'), 'post-turn\n');
    await restoreTurn(repo, 's1', 1);
    expect(existsSync(join(repo, 'keep', 'old.txt'))).toBe(true);
    expect(existsSync(join(repo, 'keep', 'new.txt'))).toBe(false);
    expect(sh(repo, 'show', 'refs/ugly-code/s1/pre-undo-1:a.txt')).toBe(
      'post-turn\n',
    );
    expect(sh(repo, 'show', 'refs/ugly-code/s1/pre-undo-1:keep/new.txt')).toBe(
      'new\n',
    );
    expect(await listTurnSnapshots(repo, 's1')).toEqual([1]);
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
