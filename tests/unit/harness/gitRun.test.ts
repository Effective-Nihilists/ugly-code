import { afterEach, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { findTool, BINARIES_ROOT } from 'ugly-app/native/server/binaries';
import { run } from '../../../client/harness/index/gitRun';

vi.mock('ugly-app/native/server/binaries', () => ({
  BINARIES_ROOT: '/studio',
  findTool: vi.fn(),
}));
vi.mock('node:child_process', () => ({
  execFile: vi.fn((_file, _args, _opts, done) => {
    done(null, 'ok\n');
    return {};
  }),
}));
afterEach(() => {
  vi.clearAllMocks();
});

it('picks up a bundled CLI installed after task startup and leaves git alone', async () => {
  vi.mocked(findTool)
    .mockReturnValueOnce(null)
    .mockReturnValueOnce('/studio/tools with spaces/gh');
  await run('/repo', 'gh', ['api', 'user']);
  expect(await run('/repo', 'gh', ['api', 'user'])).toBe('ok');
  await run('/repo', 'git', ['status']);
  expect(findTool).toHaveBeenCalledWith(BINARIES_ROOT, 'gh');
  expect(vi.mocked(execFile).mock.calls.map((c) => c[0])).toEqual([
    'gh',
    '/studio/tools with spaces/gh',
    'git',
  ]);
});

it('reports an unavailable executable without replaying a GitHub write', async () => {
  vi.mocked(findTool).mockReturnValueOnce('/studio/gh');
  vi.mocked(execFile).mockImplementationOnce(((
    _cmd: unknown,
    _args: unknown,
    _opts: unknown,
    done: (e: Error) => void,
  ) => {
    done(Object.assign(new Error('private path'), { code: 'ENOENT' }));
    return {};
  }) as unknown as typeof execFile);
  await expect(
    run('/repo', 'gh', ['api', '-X', 'POST', 'example']),
  ).rejects.toThrow('Bundled tools');
  expect(execFile).toHaveBeenCalledTimes(1);
});

it('offers bundled credentials only for github.com and only for a network operation', async () => {
  vi.mocked(findTool).mockReturnValueOnce("/Studio's tools/gh");
  await run('/repo', 'git', ['fetch', '--', 'origin']);
  expect(vi.mocked(execFile).mock.calls[0][1]).toEqual([
    '-c',
    "credential.https://github.com.helper=!'/Studio'\\''s tools/gh' auth git-credential",
    'fetch',
    '--',
    'origin',
  ]);
});
