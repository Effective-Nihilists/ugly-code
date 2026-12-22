import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, it, expect } from 'vitest';
import {
  gitOperation,
  operationInfo,
} from '../../../client/harness/index/gitOperations';
import { GitOperation } from '../../../shared/harness/gitOperations';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { force: true, recursive: true });
});
async function checkout() {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'git-ops-')));
  roots.push(path);
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: path, encoding: 'utf8' }).trim();
  const write = (name: string, text: string) =>
    writeFileSync(join(path, name), text);
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  write('a', 'base');
  git('add', 'a');
  git('commit', '-qm', 'initial');
  const { head } = await operationInfo(path);
  const base = { op: 'operate', path, branch: 'main', head } as const;
  return { base, git, write };
}
it('switches between clean branches and refuses to carry dirty files or overwrite an existing branch', async () => {
  const { base, git, write } = await checkout();
  const create = GitOperation.parse({
    ...base,
    operation: 'create',
    target: 'topic/one',
  });
  expect(await gitOperation(create)).toEqual({ path: base.path });
  expect(git('branch', '--show-current')).toBe('topic/one');
  expect((await gitOperation(create)).error).toContain('changed');
  const back = GitOperation.parse({
    ...base,
    branch: 'topic/one',
    operation: 'switch',
    target: 'main',
  });
  expect(await gitOperation(back)).toEqual({ path: base.path });
  write('a', 'dirty');
  expect(
    (await gitOperation({ ...create, operation: 'switch' })).error,
  ).toContain('Commit');
  expect(git('branch', '--show-current')).toBe('main');
  expect(git('diff')).toContain('dirty');
});
it('commits literal filenames and leaves other index entries staged', async () => {
  const { base, git, write } = await checkout();
  write('a', 'pending');
  git('add', 'a');
  write('a*', 'one');
  write('abc', 'two');
  expect((await operationInfo(base.path)).paths).toEqual(['a', 'a*', 'abc']);
  const commit = GitOperation.parse({
    ...base,
    operation: 'commit',
    message: 'snapshot',
    paths: ['a*'],
  });
  expect(await gitOperation(commit)).toEqual({ path: base.path });
  expect(git('show', '--format=', '--name-only')).toBe('a*');
  expect(git('diff', '--cached', '--name-only')).toBe('a');
  expect((await gitOperation(commit)).error).toContain('changed');
});
it('rejects unselected path expansion, option injection and unknown push destinations', async () => {
  const { base, write } = await checkout();
  write('a', 'edited');
  expect(
    (
      await gitOperation({
        ...base,
        operation: 'commit',
        message: 'test',
        paths: ['.'],
      })
    ).error,
  ).toContain('select');
  expect(
    (await gitOperation({ ...base, operation: 'push', remote: 'unknown' }))
      .error,
  ).toContain('remote');
  expect(
    GitOperation.safeParse({ ...base, operation: 'create', target: '--force' })
      .success,
  ).toBe(false);
});

it('keeps partial staging intact when a file was edited again', async () => {
  const { base, git, write } = await checkout();
  write('a', 'staged');
  git('add', 'a');
  write('a', 'later');
  expect(
    (
      await gitOperation({
        ...base,
        operation: 'commit',
        message: 'review',
        paths: ['a'],
      })
    ).error,
  ).toContain('partially staged');
  expect(git('show', ':a')).toBe('staged');
  expect(git('diff')).toContain('later');
});
