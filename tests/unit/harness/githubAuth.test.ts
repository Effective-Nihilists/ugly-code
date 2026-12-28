import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { run } from '../../../client/harness/index/gitRun';
import {
  githubAuth,
  stopGithubLogin,
} from '../../../client/harness/index/githubAuth';
vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('ugly-app/native/server/binaries', () => ({
  findTool: () => '/studio/gh',
  BINARIES_ROOT: '/studio',
}));
vi.mock('../../../client/harness/index/gitRun', () => ({ run: vi.fn() }));
const id = 'ded00000-0000-4000-8000-000000000001';
const other = 'ded00000-0000-4000-8000-000000000002';
function child() {
  const proc = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    kill: vi.fn(),
  });
  vi.mocked(spawn).mockReturnValue(proc as unknown as ReturnType<typeof spawn>);
  return proc;
}
beforeEach(() => {
  vi.stubEnv('GH_TOKEN', '');
  vi.stubEnv('GITHUB_TOKEN', '');
  vi.clearAllMocks();
});
afterEach(() => {
  stopGithubLogin();
  vi.unstubAllEnvs();
});
it('extracts only a split device code, scopes polling and verifies the account after exit', async () => {
  const p = child();
  expect(await githubAuth({ op: 'start', id })).toEqual({ state: 'pending' });
  p.stderr.emit('data', Buffer.from('First copy your one-time code: ABCD-'));
  p.stderr.emit('data', Buffer.from('1234\nsecret'));
  expect(await githubAuth({ op: 'start', id })).toEqual({
    state: 'pending',
    code: 'ABCD-1234',
  });
  expect(await githubAuth({ op: 'poll', id: other })).toHaveProperty(
    'state',
    'error',
  );
  await githubAuth({ op: 'cancel', id: other });
  expect(p.kill).not.toHaveBeenCalled();
  expect(spawn).toHaveBeenCalledTimes(1);
  vi.mocked(run).mockResolvedValue(
    JSON.stringify([{ login: 'reviewer', active: true, state: 'success' }]),
  );
  p.emit('close', 0);
  await vi.waitFor(async () =>
    expect(await githubAuth({ op: 'poll', id })).toMatchObject({
      state: 'connected',
      login: 'reviewer',
    }),
  );
});
it('cancels a pending login, ignores its late exit and allows retry', async () => {
  const p = child();
  await githubAuth({ op: 'start', id });
  await githubAuth({ op: 'cancel', id });
  expect(p.kill).toHaveBeenCalledOnce();
  p.emit('close', 0);
  expect(await githubAuth({ op: 'poll', id })).toHaveProperty('state', 'error');
  const next = child();
  await githubAuth({ op: 'start', id: other });
  next.emit('close', 1);
  expect(await githubAuth({ op: 'poll', id: other })).toHaveProperty(
    'state',
    'error',
  );
});
it('does not accept CLI arguments or expose a token in a failed status check', async () => {
  await expect(
    githubAuth({ op: 'start', id, args: ['--show-token'] }),
  ).rejects.toThrow();
  expect(spawn).not.toHaveBeenCalled();
  vi.mocked(run).mockRejectedValue(new Error('secret'));
  expect(await githubAuth({ op: 'status' })).toEqual({ state: 'disconnected' });
});

it('rejects stale account changes before touching the CLI configuration', async () => {
  vi.mocked(run).mockResolvedValue(
    JSON.stringify([{ login: 'new-user', active: true, state: 'success' }]),
  );
  for (const op of ['logout', 'setup-git', 'switch']) {
    expect(await githubAuth({ op, login: 'old-user' })).toHaveProperty(
      'state',
      'error',
    );
  }
  expect(vi.mocked(run).mock.calls.every((c) => c[2][1] === 'status')).toBe(
    true,
  );
  await expect(githubAuth({ op: 'switch', login: '--help' })).rejects.toThrow();
});

it('switches only to a known account and rereads the active login', async () => {
  const users = (active: string) =>
    JSON.stringify(
      ['one', 'two'].map((login) => ({
        login,
        active: login === active,
        state: 'success',
      })),
    );
  vi.mocked(run)
    .mockResolvedValueOnce(users('one'))
    .mockResolvedValueOnce('')
    .mockResolvedValueOnce(users('two'));
  expect(await githubAuth({ op: 'switch', login: 'two' })).toMatchObject({
    state: 'connected',
    login: 'two',
  });
  expect(vi.mocked(run).mock.calls[1][2]).toEqual([
    'auth',
    'switch',
    '--hostname',
    'github.com',
    '--user',
    'two',
  ]);
});
