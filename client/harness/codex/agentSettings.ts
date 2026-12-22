import { settingsSources } from '../index/settingsSources';
import { codexPlugins, codexPolicy, codexStatus } from './catalog';
import { z } from 'zod';
import type {
  SettingsRequest,
  SettingRow,
} from '../../../shared/harness/agentSettings';
import type { AppServer } from './appServer';

const config = z.object({
  mcp_servers: z
    .record(
      z.string(),
      z.looseObject({
        enabled: z.boolean().optional(),
        url: z.string().optional(),
      }),
    )
    .nullish(),
});
const servers = z.object({
  config,
  layers: z
    .array(
      z.object({
        name: z.object({ type: z.string(), profile: z.string().nullish() }),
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
  { section, change, action }: SettingsRequest,
  threadId?: string,
): Promise<SettingRow[]> {
  if (
    section === 'plugins' ||
    section === 'permissions' ||
    section === 'context'
  ) {
    const files = await settingsSources(
      'codex',
      section,
      threadId ? cwd : undefined,
    );
    const catalog =
      section === 'plugins'
        ? await codexPlugins(app, cwd)
        : section === 'permissions'
          ? await codexPolicy(app, cwd)
          : [];
    return [...catalog, ...files];
  }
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
      (l) => l.name.type === 'user' && !l.disabledReason && !l.name.profile,
    );
    const rows = Object.entries(result.config.mcp_servers ?? {}).map(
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
          ...(writable &&
          server.url &&
          Object.keys(user?.config.mcp_servers?.[name] ?? server).every(
            (k) => k === 'enabled' || k === 'url',
          )
            ? { editable: true }
            : {}),
          ...(writable
            ? { enabled: server.enabled ?? true, version: user?.version }
            : {}),
        };
      },
    );

    return { rows, version: user?.version };
  };
  const initial = await read();
  const { version } = initial;
  let rows = initial.rows;
  const write = async (id: string, suffix: string, value: unknown) => {
    if (!version || !/^[a-zA-Z0-9_-]+$/.test(id))
      throw new Error('Invalid server selection.');
    await app.call(
      'config/value/write',
      {
        keyPath: 'mcp_servers.' + id + suffix,
        value,
        mergeStrategy: 'replace',
        expectedVersion: version,
      },
      z.object({ status: z.literal('ok') }),
    );
    rows = (await read()).rows;
  };
  if (change) {
    if (!rows.some((r) => r.name === change.id && r.version))
      throw new Error('Invalid server selection.');
    await write(change.id, '.enabled', change.enabled);
    if (rows.find((r) => r.name === change.id)?.enabled !== change.enabled)
      throw new Error('Project configuration overrides this setting.');
  }
  let authorizationUrl: string | undefined;
  if (action && 'id' in action) {
    const target = rows.find((r) => r.name === action.id);
    if (action.kind === 'add' && !target) {
      await write(action.id, '', { url: action.url });
    } else if (action.kind === 'edit' && target?.editable) {
      await write(action.id, '.url', action.url);
    } else if (action.kind === 'remove' && target?.version) {
      await write(action.id, '', null);
    } else if (action.kind === 'reconnect' && target?.version) {
      await app.call('config/mcpServer/reload', {}, z.object({}));
    } else if (action.kind === 'authorize' && threadId && target?.version) {
      const result = await app.call(
        'mcpServer/oauth/login',
        { name: action.id, threadId },
        z.object({ authorizationUrl: z.url() }),
      );
      authorizationUrl = result.authorizationUrl;
    } else throw new Error('Invalid server selection.');
  }
  const live = await codexStatus(app, threadId).catch(() => []);
  const entries: SettingRow[] = rows.map(({ version: hash, ...row }) => {
    const status = live.find((s) => s.name === row.name);
    return {
      ...status,
      ...row,
      ...(status && !hash ? { authorize: false, reconnect: false } : {}),
      ...(authorizationUrl && action && 'id' in action && action.id === row.name
        ? { authorizationUrl }
        : {}),
    };
  });
  for (const server of live)
    if (!entries.some((r) => r.name === server.name))
      entries.push({ ...server, reconnect: false, authorize: false });
  return entries;
}
