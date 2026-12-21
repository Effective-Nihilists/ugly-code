import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { personalSettings } from '../../../client/harness/index/personalSettings';
import { startAppServer } from '../../../client/harness/codex/appServer';

vi.mock('../../../client/studio/agent/codexCliDetect', () => ({
  detectCodexCli: async () => '/bin/codex',
}));
vi.mock('../../../client/harness/codex/appServer', () => ({
  startAppServer: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

it('reads personal Codex settings without launching a thread and closes on failure', async () => {
  vi.stubEnv('UGLY_AUTH_TOKEN', 'private');
  const call = vi
    .fn()
    .mockResolvedValueOnce({ data: [] })
    .mockRejectedValueOnce(new Error('offline'));
  const initialize = vi.fn();
  const close = vi.fn(async () => {});
  vi.mocked(startAppServer).mockReturnValue({
    call,
    initialize,
    close,
  } as unknown as ReturnType<typeof startAppServer>);
  expect(await personalSettings('codex', { section: 'skills' })).toEqual([]);
  expect(vi.mocked(startAppServer).mock.calls[0]?.[0].env).not.toHaveProperty(
    'UGLY_AUTH_TOKEN',
  );
  expect(call).toHaveBeenCalledWith(
    'skills/list',
    { cwds: [homedir()], forceReload: true },
    expect.anything(),
  );
  await expect(personalSettings('codex', { section: 'mcp' })).rejects.toThrow(
    'offline',
  );
  expect(initialize).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledTimes(2);
  expect(call).toHaveBeenCalledTimes(2);
});

it('returns only paths and labels for personal Claude files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'claude-settings-'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', dir);
  try {
    const path = join(dir, 'skills/review/SKILL.md');
    await mkdir(join(dir, 'skills/review'), { recursive: true });
    await writeFile(path, 'private');
    await writeFile(join(dir, '.claude.json'), 'private');
    expect(await personalSettings('claude', { section: 'skills' })).toEqual([
      { name: 'review', path, detail: 'Personal' },
    ]);
    expect(await personalSettings('claude', { section: 'mcp' })).toEqual([
      {
        name: '.claude.json',
        path: join(dir, '.claude.json'),
        detail: 'Personal MCP configuration',
      },
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
