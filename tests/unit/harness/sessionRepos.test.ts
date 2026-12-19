import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  discoverSessionRepos,
  rankRepos,
} from '../../../client/harness/git/sessionRepos';
import { markRepoAssets } from '../../../client/harness/assets/sessionAssets';
import type { Asset } from '../../../client/harness/assets/sessionAssets';

const dirs: string[] = [];

function base(): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'ugly-code-repos-')));
  dirs.push(d);
  return d;
}

function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function mkRepo(dir: string): string {
  mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q');
  sh(dir, 'config', 'user.email', 'test@example.com');
  sh(dir, 'config', 'user.name', 'Test');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('discoverSessionRepos', () => {
  it('a cwd inside a repo is a single repo', async () => {
    const b = base();
    const repo = mkRepo(join(b, 'one'));
    mkdirSync(join(repo, 'sub'));
    const r = await discoverSessionRepos(join(repo, 'sub'), []);
    expect(r).toEqual({ kind: 'single', root: repo });
  });

  it('a folder of repos lists the touched and the dirty ones, most touched first', async () => {
    const b = base();
    const a = mkRepo(join(b, 'alpha'));
    const z = mkRepo(join(b, 'zulu'));
    mkRepo(join(b, 'clean'));
    mkdirSync(join(b, 'notes'));
    writeFileSync(join(b, 'notes', 'n.md'), 'x');
    // zulu: dirty but touched once; alpha: touched twice (one in a folder that no longer exists).
    writeFileSync(join(z, 'a.txt'), 'changed\n');
    writeFileSync(join(a, 'b.txt'), 'new\n');
    const r = await discoverSessionRepos(b, [
      join(a, 'b.txt'),
      join(a, 'gone', 'deep', 'c.ts'),
      join(z, 'a.txt'),
      join(b, 'notes', 'n.md'),
    ]);
    expect(r.kind).toBe('multi');
    if (r.kind !== 'multi') return;
    expect(r.repos.map((x) => x.root)).toEqual([a, z]);
    expect(r.repos[0]).toMatchObject({ touched: 2 });
    expect(r.repos[1]).toMatchObject({ touched: 1 });
    expect(r.repos[1].dirty).toBeGreaterThan(0);
    expect(r.partial).toBe(false);
  });

  it('includes a dirty repo the session did not touch, and a touched repo outside cwd', async () => {
    const b = base();
    const other = base();
    const d = mkRepo(join(b, 'dirty'));
    writeFileSync(join(d, 'new.txt'), 'n\n');
    const far = mkRepo(join(other, 'far'));
    const r = await discoverSessionRepos(b, [join(far, 'a.txt')]);
    if (r.kind !== 'multi') throw new Error('expected multi');
    expect(r.repos.map((x) => x.root)).toEqual([far, d]);
    expect(r.repos[1]).toMatchObject({ touched: 0, dirty: 1 });
  });

  it('caps the number of repos', async () => {
    const b = base();
    for (const n of ['r1', 'r2', 'r3'])
      writeFileSync(join(mkRepo(join(b, n)), 'x.txt'), 'x');
    const r = await discoverSessionRepos(b, [], { maxRepos: 2 });
    if (r.kind !== 'multi') throw new Error('expected multi');
    expect(r.repos).toHaveLength(2);
  });

  it('stops at the time box without throwing', async () => {
    const b = base();
    writeFileSync(join(mkRepo(join(b, 'r1')), 'x.txt'), 'x');
    const r = await discoverSessionRepos(b, [], { timeoutMs: 0 });
    if (r.kind !== 'multi') throw new Error('expected multi');
    expect(r.partial).toBe(true);
  });

  it('a folder that does not exist is multi with no repos', async () => {
    const r = await discoverSessionRepos('/definitely/not/here/xyz', []);
    expect(r).toEqual({ kind: 'multi', repos: [], partial: false });
  });
});

describe('rankRepos', () => {
  it('orders by touched, then dirty, then path', () => {
    expect(
      rankRepos([
        { root: '/b', touched: 0, dirty: 5 },
        { root: '/a', touched: 0, dirty: 5 },
        { root: '/c', touched: 3, dirty: 0 },
        { root: '/d', touched: 0, dirty: 9 },
      ]).map((r) => r.root),
    ).toEqual(['/c', '/d', '/a', '/b']);
  });
});

describe('markRepoAssets', () => {
  const asset = (path: string, insideRepo: boolean): Asset => ({
    path,
    kind: 'code',
    change: 'edited',
    insideRepo,
    turn: 1,
  });
  it('in a folder of repos, a file is inside a repo only when one of the repos holds it', () => {
    const out = markRepoAssets(
      [
        asset('/w/app/x.ts', true),
        asset('/w/notes.md', true),
        asset('/tmp/s.md', false),
      ],
      ['/w/app', '/w/lib'],
    );
    expect(out.map((a) => a.insideRepo)).toEqual([true, false, false]);
  });
  it('a touched repo outside cwd counts as a repo', () => {
    expect(
      markRepoAssets([asset('/elsewhere/r/x.ts', false)], ['/elsewhere/r'])[0]
        .insideRepo,
    ).toBe(true);
  });
});
