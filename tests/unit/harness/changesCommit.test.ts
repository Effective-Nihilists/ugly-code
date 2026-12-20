import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNodeUglyNative } from 'ugly-app/native';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { handleDiff } from '../../../client/harness/git/changesQueries';
import { aiCountFor } from '../../../client/harness/ui/changesAnchor';
import {
  aiWarningText,
  commitPaths,
} from '../../../client/harness/ui/ChangesView';
import { parseUnifiedDiff } from '../../../client/harness/ui/diffModel';
import { commitFiles } from '../../../client/studio/panels/gitCommit';

const dirs: string[] = [];
let saved: unknown;
beforeAll(() => {
  saved = (globalThis as { UglyNative?: unknown }).UglyNative;
  (globalThis as { UglyNative?: unknown }).UglyNative = createNodeUglyNative();
});
afterAll(() => {
  (globalThis as { UglyNative?: unknown }).UglyNative = saved;
});
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}
function mkRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ugly-code-chg-'));
  dirs.push(dir);
  sh(dir, 'init', '-q');
  sh(dir, 'config', 'user.email', 't@example.com');
  sh(dir, 'config', 'user.name', 'T');
  mkdirSync(join(dir, 'sub'));
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  writeFileSync(join(dir, 'other.txt'), 'o\n');
  writeFileSync(join(dir, 'sub', 'b.txt'), 'b\n');
  writeFileSync(join(dir, 'gone.txt'), 'g\n');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'init');
  return dir;
}
async function shownPaths(dir: string): Promise<string[]> {
  const r = await handleDiff({
    cwd: dir,
    sessionId: 's1',
    scope: { kind: 'uncommitted' },
  });
  if ('error' in r || r.diff === null) throw new Error('no diff');
  return commitPaths(parseUnifiedDiff(r.diff));
}

describe('Changes view against a real repo', () => {
  it('the index task diff handler returns the uncommitted file', async () => {
    const dir = mkRepo();
    writeFileSync(join(dir, 'a.txt'), 'a\nchanged\n');
    const r = await handleDiff({
      cwd: dir,
      sessionId: 's1',
      scope: { kind: 'uncommitted' },
    });
    expect(r).toMatchObject({ diff: expect.stringContaining('+changed') });
    expect(
      parseUnifiedDiff((r as { diff: string }).diff).map((f) => f.path),
    ).toEqual(['a.txt']);
  });

  it('rejects a session id that could not be a safe ref name', async () => {
    expect(
      await handleDiff({
        cwd: '/x',
        sessionId: '../x',
        scope: { kind: 'session' },
      }),
    ).toHaveProperty('error');
  });

  it('exact commit takes only the listed paths and leaves other staged files staged', async () => {
    const dir = mkRepo();
    writeFileSync(join(dir, 'a.txt'), 'a2\n');
    writeFileSync(join(dir, 'other.txt'), 'o2\n');
    sh(dir, 'add', 'other.txt');
    const r = await commitFiles(dir, ['a.txt'], 'only a', { exact: true });
    expect(r.ok).toBe(true);
    expect(sh(dir, 'show', '--name-only', '--format=', 'HEAD').trim()).toBe(
      'a.txt',
    );
    expect(sh(dir, 'diff', '--cached', '--name-only').trim()).toBe('other.txt');
  });

  it('default mode still commits the whole index (GitPanel behaviour)', async () => {
    const dir = mkRepo();
    writeFileSync(join(dir, 'a.txt'), 'a2\n');
    writeFileSync(join(dir, 'other.txt'), 'o2\n');
    sh(dir, 'add', 'other.txt');
    expect((await commitFiles(dir, ['a.txt'], 'both')).ok).toBe(true);
    expect(
      sh(dir, 'show', '--name-only', '--format=', 'HEAD')
        .trim()
        .split('\n')
        .sort(),
    ).toEqual(['a.txt', 'other.txt']);
  });

  it('a session cwd in a subdirectory commits repo-root paths, including deletions', async () => {
    const dir = mkRepo();
    writeFileSync(join(dir, 'a.txt'), 'a2\n');
    writeFileSync(join(dir, 'sub', 'b.txt'), 'b2\n');
    rmSync(join(dir, 'gone.txt'));
    const paths = await shownPaths(dir);
    expect(paths.sort()).toEqual(['a.txt', 'gone.txt', 'sub/b.txt']);
    const r = await commitFiles(join(dir, 'sub'), paths, 'from sub', {
      exact: true,
    });
    expect(r.out).not.toMatch(/fatal|error/i);
    expect(r.ok).toBe(true);
    expect(
      sh(dir, 'show', '--name-only', '--format=', 'HEAD')
        .trim()
        .split('\n')
        .sort(),
    ).toEqual(['a.txt', 'gone.txt', 'sub/b.txt']);
    expect(sh(dir, 'status', '--porcelain').trim()).toBe('');
  });

  it('a rename commits both sides', async () => {
    const dir = mkRepo();
    renameSync(join(dir, 'a.txt'), join(dir, 'renamed.txt'));
    const paths = await shownPaths(dir);
    expect(paths.sort()).toEqual(['a.txt', 'renamed.txt']);
    expect((await commitFiles(dir, paths, 'rename', { exact: true })).ok).toBe(
      true,
    );
    expect(sh(dir, 'status', '--porcelain').trim()).toBe('');
    expect(
      sh(dir, 'show', '--name-status', '--format=', '-M', 'HEAD').trim(),
    ).toMatch(/^R\d*\s+a\.txt\s+renamed\.txt$/);
  });

  it('glob characters in file names are literal', async () => {
    const dir = mkRepo();
    writeFileSync(join(dir, 'x[1].txt'), 'x\n');
    writeFileSync(join(dir, 'x1.txt'), 'y\n');
    const r = await commitFiles(dir, ['x[1].txt'], 'literal', { exact: true });
    expect(r.ok).toBe(true);
    expect(sh(dir, 'show', '--name-only', '--format=', 'HEAD').trim()).toBe(
      'x[1].txt',
    );
    expect(sh(dir, 'status', '--porcelain').trim()).toBe('?? x1.txt');
  });

  it("commits as the user's own git identity in both modes", async () => {
    const dir = mkRepo();
    writeFileSync(join(dir, 'a.txt'), 'a2\n');
    expect(
      (await commitFiles(dir, ['a.txt'], 'mine', { exact: true })).ok,
    ).toBe(true);
    expect(sh(dir, 'log', '-1', '--format=%an <%ae>|%cn <%ce>').trim()).toBe(
      'T <t@example.com>|T <t@example.com>',
    );
    writeFileSync(join(dir, 'a.txt'), 'a3\n');
    expect((await commitFiles(dir, ['a.txt'], 'mine too')).ok).toBe(true);
    expect(sh(dir, 'log', '-1', '--format=%an <%ae>').trim()).toBe(
      'T <t@example.com>',
    );
  });

  it('falls back to the Studio identity only when the user has none', async () => {
    const dir = mkRepo();
    sh(dir, 'config', '--unset', 'user.name');
    sh(dir, 'config', '--unset', 'user.email');
    const saved = {
      g: process.env.GIT_CONFIG_GLOBAL,
      s: process.env.GIT_CONFIG_NOSYSTEM,
    };
    process.env.GIT_CONFIG_GLOBAL = '/dev/null';
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    try {
      writeFileSync(join(dir, 'a.txt'), 'a2\n');
      const r = await commitFiles(dir, ['a.txt'], 'fallback', { exact: true });
      expect(r.out).not.toMatch(/fatal/);
      expect(r.ok).toBe(true);
    } finally {
      if (saved.g === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = saved.g;
      if (saved.s === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
      else process.env.GIT_CONFIG_NOSYSTEM = saved.s;
    }
    expect(sh(dir, 'log', '-1', '--format=%an <%ae>').trim()).toBe(
      'Ugly Studio <studio@ugly.bot>',
    );
  });
});

describe('the @ai commit warning', () => {
  it('counts comments in the committed paths only, with the exact wording', () => {
    const c = (absPath: string) => ({ absPath }) as never;
    const scan = {
      comments: [c('/r/a.ts'), c('/r/dir/b.ts'), c('/r/other.ts')],
      truncated: false,
      timedOut: false,
      scannedAt: 0,
      errors: [],
    };
    const n = aiCountFor(['a.ts', 'dir/b.ts'], '/r', scan);
    expect(n).toBe(2);
    expect(aiWarningText(n)).toBe('2 @ai comments will be committed');
    expect(aiWarningText(1)).toBe('1 @ai comment will be committed');
  });
});
