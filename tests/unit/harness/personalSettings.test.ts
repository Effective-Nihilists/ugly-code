import { phoneSettings } from '../../../shared/harness/agentSettings';
import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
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

it('changes only a simple personal Claude endpoint and leaves authenticated servers alone', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'personal-mcp-'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', dir);
  try {
    const path = join(dir, '.claude.json');
    const server = { type: 'http', url: 'https://example.com/mcp' };
    const secure = { ...server, headers: { Authorization: 'private' } };
    await writeFile(
      path,
      JSON.stringify({ other: 12, mcpServers: { simple: server, secure } }),
    );
    const action = {
      kind: 'edit' as const,
      id: 'simple',
      url: 'https://new.example.com/mcp',
    };
    const rows = await personalSettings('claude', { section: 'mcp', action });
    expect(rows.find((r) => r.name === 'simple')?.editable).toBe(true);
    expect(rows.find((r) => r.name === 'secure')?.editable).toBeUndefined();
    expect(JSON.stringify(rows)).not.toContain('private');
    await expect(
      personalSettings('claude', {
        section: 'mcp',
        action: { ...action, id: 'secure' },
      }),
    ).rejects.toThrow();
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      other: 12,
      mcpServers: { simple: { ...server, url: action.url }, secure },
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('keeps scoped Claude rules private, guards against stale updates and preserves unrelated preferences', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'personal-config-'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', dir);
  try {
    const path = join(dir, 'settings.json');
    const original = {
      model: 'abc',
      permissions: { allow: ['Read', 'Bash(private)'], deny: ['Write'] },
      enabledPlugins: { example: false },
      hooks: { Stop: [{ command: 'private' }] },
    };
    await writeFile(path, JSON.stringify(original));
    const rows = await personalSettings('claude', { section: 'permissions' });
    const control = rows.find((r) => r.name === 'Read')?.control;
    if (control?.kind !== 'permission') throw new Error('Missing rule');
    expect(rows.find((r) => r.name === 'Bash')?.control).toBeUndefined();
    expect(JSON.stringify(rows)).not.toContain('private');
    expect(JSON.stringify(phoneSettings(rows))).not.toContain(control.version);
    await personalSettings('claude', {
      section: 'permissions',
      action: { ...control, mode: 'ask' },
    });
    await expect(
      personalSettings('claude', { section: 'permissions', action: control }),
    ).rejects.toThrow('changed');
    for (const kind of ['plugin', 'hooks']) {
      const list = await personalSettings('claude', { section: 'plugins' });
      const row = list.find((r) => r.control?.kind === kind)?.control;
      if (!row || row.kind === 'permission') throw new Error('Missing switch');
      await personalSettings('claude', {
        section: 'plugins',
        action: { ...row, enabled: !row.enabled },
      });
    }
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      ...original,
      permissions: { allow: ['Bash(private)'], ask: ['Read'], deny: ['Write'] },
      enabledPlugins: { example: true },
      disableAllHooks: true,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
