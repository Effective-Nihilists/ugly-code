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
