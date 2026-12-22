import { expect, it, vi } from 'vitest';
import { SettingsRequest } from '../../../shared/harness/agentSettings';
import { codexSettings } from '../../../client/harness/codex/agentSettings';
import type { AppServer } from '../../../client/harness/codex/appServer';
import { claudeSettings } from '../../../client/harness/proxy/claudeSettings';
import type { QueryLike } from '../../../client/harness/proxy/SessionProxy';

it('accepts only HTTPS endpoints without inline credentials, fragments or parameters', () => {
  const valid = { kind: 'add', id: 'notes', url: 'https://example.com/mcp' };
  expect(
    SettingsRequest.safeParse({ section: 'mcp', action: valid }).success,
  ).toBe(true);
  for (const url of [
    'invalid',
    'file:///tmp',
    'https://a:b@example.com',
    'https://example.com/?token=x',
    'https://example.com/#x',
  ]) {
    expect(
      SettingsRequest.safeParse({ section: 'mcp', action: { ...valid, url } })
        .success,
    ).toBe(false);
  }
  expect(
    SettingsRequest.safeParse({ section: 'context', action: valid }).success,
  ).toBe(false);
});
it('edits only a simple personal Codex URL and inspects sanitized tool and resource catalogs', async () => {
  const personal = {
    notes: { url: 'https://example.com/' },
    locked: {
      url: 'https://example.com/',
      http_headers: { Authorization: 'secret' },
    },
  };
  const call = vi.fn(async (method: string) => {
    if (method === 'config/read')
      return {
        config: { mcp_servers: personal },
        layers: [
          {
            name: { type: 'user' },
            version: 'v1',
            config: { mcp_servers: personal },
          },
        ],
      };
    if (method === 'mcpServerStatus/list')
      return {
        data: [
          {
            name: 'notes',
            runtimeStatus: 'connected',
            tools: { read: { name: 'Read', description: 'Read a note' } },
            resources: [{ name: 'Notebook', uri: 'secret' }],
            authStatus: 'oAuth',
            httpUrl: 'secret',
          },
        ],
      };
    return { status: 'ok' };
  });
  const app = { call } as unknown as AppServer;
  const action = {
    kind: 'edit' as const,
    id: 'notes',
    url: 'https://new.example.com/mcp',
  };
  const rows = await codexSettings(
    app,
    '/home',
    { section: 'mcp', action },
    'thread',
  );
  expect(call).toHaveBeenCalledWith(
    'config/value/write',
    expect.objectContaining({
      keyPath: 'mcp_servers.notes.url',
      value: action.url,
      expectedVersion: 'v1',
    }),
    expect.anything(),
  );
  expect(rows[0]).toMatchObject({
    tools: ['Read · Read a note'],
    resources: ['Notebook'],
  });
  expect(JSON.stringify(rows)).not.toContain('secret');
  expect(rows[0]?.toolControls).toEqual([
    {
      kind: 'mcpTool',
      id: 'notes',
      tool: 'Read',
      version: 'v1',
      enabled: true,
    },
  ]);
  const tool = {
    kind: 'mcpTool' as const,
    id: 'notes',
    tool: 'Read',
    version: 'v1',
    enabled: false,
  };
  await codexSettings(app, '/home', { section: 'mcp', action: tool }, 'thread');
  expect(call).toHaveBeenCalledWith(
    'config/value/write',
    {
      keyPath: 'mcp_servers.notes.disabled_tools',
      value: ['Read'],
      mergeStrategy: 'replace',
      expectedVersion: 'v1',
    },
    expect.anything(),
  );
  await expect(
    codexSettings(
      app,
      '/home',
      { section: 'mcp', action: { ...tool, tool: 'Write' } },
      'thread',
    ),
  ).rejects.toThrow('Tool unavailable');
  await expect(
    codexSettings(app, '/home', {
      section: 'mcp',
      action: { ...action, id: 'locked' },
    }),
  ).rejects.toThrow('Invalid server');
});
it('keeps managed Claude servers read-only and only applies a listed output style', async () => {
  const updateSettings = vi.fn();
  const q = {
    mcpServerStatus: async () => [
      { name: 'managed', status: 'connected', scope: 'managed' },
    ],
    toggleMcpServer: vi.fn(),
    initializationResult: async () => ({
      output_style: 'Default',
      available_output_styles: ['Default'],
    }),
    reloadOutputStyles: async () => ({
      available_output_styles: ['Default', 'Review'],
    }),
    updateSettings,
    getContextUsage: async () => ({
      categories: [],
      memoryFiles: [],
      mcpTools: [],
    }),
  } as unknown as QueryLike;
  await expect(
    claudeSettings(q, '/w', undefined, {
      section: 'mcp',
      change: { id: 'managed', enabled: false },
    }),
  ).rejects.toThrow('Server unavailable');
  await expect(
    claudeSettings(q, '/w', undefined, {
      section: 'context',
      action: { kind: 'style', id: 'unknown' },
    }),
  ).rejects.toThrow('Output style');
  await claudeSettings(q, '/w', undefined, {
    section: 'context',
    action: { kind: 'style', id: 'Review' },
  });
  expect(updateSettings).toHaveBeenCalledExactlyOnceWith('localSettings', {
    outputStyle: 'Review',
  });
});

it('toggles installed Codex plugins and trusted user hooks with version checks', async () => {
  const call = vi.fn(async (method: string) => {
    if (method === 'config/read')
      return {
        layers: [{ name: { type: 'user' }, version: 'v1', config: {} }],
      };
    if (method === 'plugin/installed')
      return {
        marketplaces: [
          {
            name: 'market',
            plugins: [
              {
                name: 'example',
                id: 'example@market',
                installed: true,
                availability: 'AVAILABLE',
                installPolicy: 'AVAILABLE',
                enabled: true,
              },
            ],
          },
        ],
      };
    if (method === 'hooks/list')
      return {
        data: [
          {
            hooks: [false, true].map((isManaged) => ({
              key: '/user/hooks.json:stop:0:0',
              handlerType: 'command',
              eventName: 'Stop',
              source: 'user',
              enabled: false,
              isManaged,
              trustStatus: 'trusted',
              currentHash: 'hash',
            })),
          },
        ],
      };
    return { status: 'ok' };
  });
  const app = { call } as unknown as AppServer;
  const rows = await codexSettings(app, '/home', { section: 'plugins' });
  expect(rows[2]?.control).toBeUndefined();
  for (const row of rows.slice(0, 2)) {
    const control = row.control;
    if (!control || control.kind === 'permission')
      throw new Error('Missing control');
    await codexSettings(app, '/home', {
      section: 'plugins',
      action: { ...control, enabled: !control.enabled },
    });
    expect(call).toHaveBeenCalledWith(
      'config/value/write',
      {
        keyPath:
          control.kind === 'plugin'
            ? 'plugins."example@market".enabled'
            : 'hooks.state."/user/hooks.json:stop:0:0".enabled',
        value: !control.enabled,
        mergeStrategy: 'replace',
        expectedVersion: 'v1',
      },
      expect.anything(),
    );
    await expect(
      codexSettings(app, '/home', {
        section: 'plugins',
        action: { ...control, version: 'old' },
      }),
    ).rejects.toThrow('unavailable');
  }
});
