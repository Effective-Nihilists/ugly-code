import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNodeUglyNative } from 'ugly-app/native';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { keepSide, treeOf } from '../../../client/harness/git/forkTrees';
import { listRecoveries } from '../../../client/harness/git/turnSnapshots';

// Lets a test act between two of Keep's steps.
const hook = vi.hoisted(() => ({
  beforeRename: (_from: string, _to: string): void => undefined,
}));
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  return {
    ...real,
    renameSync: (from: string, to: string) => {
      hook.beforeRename(from, to);
      real.renameSync(from, to);
    },
  };
});

let savedNative: unknown;
beforeAll(() => {
  savedNative = (globalThis as { UglyNative?: unknown }).UglyNative;
  (globalThis as { UglyNative?: unknown }).UglyNative = createNodeUglyNative();
});
afterAll(() => {
  (globalThis as { UglyNative?: unknown }).UglyNative = savedNative;
});

const sh = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8' });

it('a rollback never replaces a file someone else wrote, and says where the old one is', async () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'ugly-code-apply-')));
  try {
    sh(repo, 'init', '-q');
    sh(repo, 'config', 'user.email', 'test@example.com');
    sh(repo, 'config', 'user.name', 'Test');
    writeFileSync(join(repo, 'a.txt'), 'one\n');
    writeFileSync(join(repo, 'b.txt'), 'bee\n');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-qm', 'x');
    const base = sh(repo, 'rev-parse', 'HEAD').trim();
    writeFileSync(join(repo, 'a.txt'), 'from A\n');
    writeFileSync(join(repo, 'b.txt'), 'from A\n');
    const keepTree = await treeOf(repo);
    writeFileSync(join(repo, 'a.txt'), 'main a\n');
    writeFileSync(join(repo, 'b.txt'), 'main b\n');
    // Keep has written a.txt; an editor saves it again, and b.txt fails.
    hook.beforeRename = (from) => {
      if (from !== join(repo, 'b.txt')) return;
      writeFileSync(join(repo, 'a.txt'), 'typed just now\n');
      throw new Error('disk error');
    };
    const r = await keepSide({
      repo,
      base,
      keepTree,
      otherTree: base,
      mainDir: repo,
      sessionId: 's1',
    });
    if (r.ok) throw new Error('kept');
    expect(r.error).not.toContain('Nothing was changed');
    expect(r.error).not.toContain('session menu');
    expect(r.error).toContain(repo);
    expect(r.error).toContain('a.txt');
    const ref = /refs\/ugly-code\/\S+\w/.exec(r.error)?.[0] ?? '';
    expect(sh(repo, 'show', `${ref}:a.txt`)).toBe('main a\n');
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('typed just now\n');
    expect(readFileSync(join(repo, 'b.txt'), 'utf8')).toBe('main b\n');
    // Not in the menu of the fork, where it would replace the fork's files.
    expect(await listRecoveries(repo, 's1')).toEqual([]);
    const left = readdirSync(repo).filter((n) => n.startsWith('.ugly-code-'));
    expect(left).toHaveLength(1);
    expect(existsSync(join(repo, left[0] ?? '', 'new'))).toBe(false);
  } finally {
    hook.beforeRename = () => undefined;
    rmSync(repo, { recursive: true, force: true });
  }
});
