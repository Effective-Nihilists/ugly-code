import { z } from 'zod';
import type {
  SettingsRequest,
  SettingRow,
} from '../../../shared/harness/agentSettings';
import type { AppServer } from './appServer';

const config = z.object({
  mcp_servers: z
    .record(z.string(), z.object({ enabled: z.boolean().optional() }))
    .nullish(),
});
const servers = z.object({
  config,
  layers: z
    .array(
      z.object({
        name: z.object({ type: z.string() }),
        version: z.string(),
        config,
        disabledReason: z.string().nullish(),
      }),
    )
    .nullish(),
});
const skills = z.object({
  data: z.array(
    z.object({
      skills: z.array(
        z.object({
          name: z.string(),
          scope: z.string(),
          path: z.string(),
          enabled: z.boolean(),
        }),
      ),
    }),
  ),
});

// Never pass server commands, tokens, environment or the raw config to the UI.
export async function codexSettings(
  app: AppServer,
  cwd: string,
  { section, change }: SettingsRequest,
): Promise<SettingRow[]> {
  if (section === 'skills') {
    const result = await app.call(
      'skills/list',
      { cwds: [cwd], forceReload: true },
      skills,
    );
    const rows = result.data
      .flatMap((group) => group.skills)
      .map(({ name, path, scope, enabled }) => ({
        name,
        path,
        detail: scope,
        enabled,
      }));
    if (change) {
      const row = rows.find((r) => r.path === change.id);
      if (!row) throw new Error('Skill no longer available.');
      const reply = await app.call(
        'skills/config/write',
        { path: row.path, enabled: change.enabled },
        z.object({ effectiveEnabled: z.boolean() }),
      );
      row.enabled = reply.effectiveEnabled;
      if (row.enabled !== change.enabled)
        throw new Error('Skill setting overridden.');
    }
    return rows;
  }
  const read = async () => {
    const result = await app.call(
      'config/read',
      { cwd, includeLayers: true },
      servers,
    );
    const user = result.layers?.find(
      (l) => l.name.type === 'user' && !l.disabledReason,
    );
    return Object.entries(result.config.mcp_servers ?? {}).map(
      ([name, server]) => {
        const writable =
          /^[a-zA-Z0-9_-]+$/.test(name) &&
          Object.hasOwn(user?.config.mcp_servers ?? {}, name) &&
          !result.layers?.some(
            (l) =>
              l !== user &&
              !l.disabledReason &&
              Object.hasOwn(l.config.mcp_servers ?? {}, name),
          );
        return {
          name,
          detail: writable ? 'Personal' : 'Managed in configuration',
          ...(writable
            ? { enabled: server.enabled ?? true, version: user?.version }
            : {}),
        };
      },
    );
  };
  let rows = await read();
  if (change) {
    const target = rows.find((r) => r.name === change.id);
    if (!target?.version) throw new Error('Invalid server selection.');
    await app.call(
      'config/value/write',
      {
        keyPath: 'mcp_servers.' + change.id + '.enabled',
        value: change.enabled,
        mergeStrategy: 'replace',
        expectedVersion: target.version,
      },
      z.object({ status: z.string() }),
    );
    rows = await read();
    if (rows.find((r) => r.name === change.id)?.enabled !== change.enabled)
      throw new Error('Project configuration overrides this setting.');
  }
  return rows.map(({ name, detail, enabled }) => ({ name, detail, enabled }));
}
