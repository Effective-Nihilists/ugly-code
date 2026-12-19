import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  defaultScanRoots,
  listFolder,
  rankRepos,
  readBranch,
  resolveStartFolder,
  scanRepos,
} from '../../../client/harness/index/folderScan';

let root: string;

async function repo(path: string, branch = 'main'): Promise<void> {
  await mkdir(join(path, '.git'), { recursive: true });
  await writeFile(join(path, '.git', 'HEAD'), `ref: refs/heads/${branch}\n`);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'folder-scan-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('scanRepos', () => {
  it('finds nested repos and skips node_modules, hidden, Library and .worktrees', async () => {
    await repo(join(root, 'GitHub', 'alpha'));
    await repo(join(root, 'GitHub', 'beta'), 'dev');
    await repo(join(root, 'code', 'group', 'gamma'));
    await repo(join(root, 'proj', 'node_modules', 'dep'));
    await repo(join(root, '.hidden', 'secret'));
    await repo(join(root, 'Library', 'thing'));
    await repo(join(root, '.worktrees', 'alpha', 'task'));
    await repo(join(root, 'GitHub', '.worktrees', 'alpha', 'task'));
    // Below the depth limit: root/a/b/c/d is depth 4.
    await repo(join(root, 'a', 'b', 'c', 'd'));

    const r = await scanRepos({
      roots: [root],
      maxDepth: 3,
      cap: 200,
      timeBudgetMs: 5000,
    });
    const names = r.repos.map((x) => x.name).sort();
    expect(names).toEqual(['alpha', 'beta', 'gamma']);
    expect(r.repos.find((x) => x.name === 'beta')?.branch).toBe('dev');
    expect(r.timedOut).toBe(false);
    expect(r.capped).toBe(false);
  });

  it('does not descend into a repo and dedupes overlapping roots', async () => {
    await repo(join(root, 'GitHub', 'alpha'));
    await repo(join(root, 'GitHub', 'alpha', 'packages', 'inner'));
    const r = await scanRepos({
      roots: [root, join(root, 'GitHub')],
      maxDepth: 3,
      cap: 200,
      timeBudgetMs: 5000,
    });
    expect(r.repos.map((x) => x.path)).toEqual([join(root, 'GitHub', 'alpha')]);
  });

  it('stops at the cap', async () => {
    for (let i = 0; i < 12; i++)
      await repo(join(root, `r${String(i).padStart(2, '0')}`));
    const r = await scanRepos({
      roots: [root],
      maxDepth: 2,
      cap: 5,
      timeBudgetMs: 5000,
    });
    expect(r.repos).toHaveLength(5);
    expect(r.capped).toBe(true);
  });

  it('stops when the time budget runs out', async () => {
    for (let i = 0; i < 5; i++) await repo(join(root, 'deep', `r${i}`));
    const r = await scanRepos({
      roots: [root],
      maxDepth: 3,
      cap: 200,
      timeBudgetMs: 0,
    });
    expect(r.timedOut).toBe(true);
    expect(r.repos.length).toBeLessThan(5);
  });

  it('ignores missing roots', async () => {
    await repo(join(root, 'x'));
    const r = await scanRepos({
      roots: [join(root, 'nope'), root],
      maxDepth: 2,
      cap: 200,
      timeBudgetMs: 5000,
    });
    expect(r.repos.map((x) => x.name)).toEqual(['x']);
  });
});

describe('defaultScanRoots', () => {
  it('lists the home folder and the usual code folders', () => {
    const roots = defaultScanRoots('/Users/a');
    expect(roots[0]).toEqual({ path: '/Users/a', maxDepth: 2 });
    expect(roots.map((r) => r.path)).toContain('/Users/a/Documents/GitHub');
    expect(roots.map((r) => r.path)).toContain('/Users/a/code');
  });
});

describe('readBranch', () => {
  it('reads a branch, a worktree gitdir file, and returns undefined when detached', async () => {
    await repo(join(root, 'a'), 'feature/x');
    expect(await readBranch(join(root, 'a'))).toBe('feature/x');

    const gd = join(root, 'a', '.git', 'worktrees', 'w');
    await mkdir(gd, { recursive: true });
    await writeFile(join(gd, 'HEAD'), 'ref: refs/heads/wt\n');
    await mkdir(join(root, 'w'));
    await writeFile(join(root, 'w', '.git'), `gitdir: ${gd}\n`);
    expect(await readBranch(join(root, 'w'))).toBe('wt');

    await mkdir(join(root, 'd', '.git'), { recursive: true });
    await writeFile(join(root, 'd', '.git', 'HEAD'), '0123456789abcdef\n');
    expect(await readBranch(join(root, 'd'))).toBeUndefined();
    expect(await readBranch(join(root, 'none'))).toBeUndefined();
  });
});

describe('listFolder', () => {
  it('lists subfolders sorted, marks repos, hides dot folders and files', async () => {
    await repo(join(root, 'Zeta'), 'trunk');
    await mkdir(join(root, 'alpha'));
    await mkdir(join(root, '.cache'));
    await writeFile(join(root, 'file.txt'), 'x');
    const r = await listFolder(root);
    expect(r.path).toBe(root);
    expect(r.entries).toEqual([
      { name: 'alpha', isDir: true, isRepo: false },
      { name: 'Zeta', isDir: true, isRepo: true, branch: 'trunk' },
    ]);
    expect(r.isRepo).toBe(false);
  });

  it('reports the folder itself as a repo and normalises the path', async () => {
    await repo(join(root, 'r'));
    const r = await listFolder(`${root}/r/./`);
    expect(r.path).toBe(join(root, 'r'));
    expect(r.isRepo).toBe(true);
    expect(r.branch).toBe('main');
  });

  it('throws for a missing folder', async () => {
    await expect(listFolder(join(root, 'missing'))).rejects.toThrow();
  });
});

describe('resolveStartFolder', () => {
  it('uses the last folder when it still exists', async () => {
    await mkdir(join(root, 'last'));
    expect(await resolveStartFolder(join(root, 'last'), root)).toBe(
      join(root, 'last'),
    );
  });
  it('falls back to home when unset, missing, or a file', async () => {
    await writeFile(join(root, 'f'), 'x');
    expect(await resolveStartFolder(null, root)).toBe(root);
    expect(await resolveStartFolder('', root)).toBe(root);
    expect(await resolveStartFolder(join(root, 'gone'), root)).toBe(root);
    expect(await resolveStartFolder(join(root, 'f'), root)).toBe(root);
    expect(await resolveStartFolder('relative/path', root)).toBe(root);
  });
});

describe('rankRepos', () => {
  it('puts session repos first by last use, then scanned repos by mtime, without duplicates', () => {
    const out = rankRepos(
      [
        { path: '/w/old', name: 'old', mtime: 10 },
        { path: '/w/new', name: 'new', mtime: 30, branch: 'main' },
        { path: '/w/used', name: 'used', mtime: 5 },
      ],
      [
        { cwd: '/w/used', lastActive: 100 },
        { cwd: '/w/other', lastActive: 200 },
        { cwd: '/w/used', lastActive: 50 },
        { cwd: '', lastActive: 300 },
      ],
    );
    expect(out.map((r) => r.path)).toEqual([
      '/w/other',
      '/w/used',
      '/w/new',
      '/w/old',
    ]);
    expect(out[1]).toMatchObject({ lastUsed: 100 });
    expect(out[2]).toMatchObject({ branch: 'main' });
  });
});

describe('scan mtime', () => {
  it('records a repo mtime for ranking', async () => {
    await repo(join(root, 'r'));
    const when = new Date('2026-01-02T00:00:00Z');
    await utimes(join(root, 'r', '.git', 'HEAD'), when, when);
    const r = await scanRepos({
      roots: [root],
      maxDepth: 1,
      cap: 10,
      timeBudgetMs: 5000,
    });
    expect(r.repos[0].mtime).toBeGreaterThan(0);
  });
});
