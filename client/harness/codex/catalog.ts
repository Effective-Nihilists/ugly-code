import { z } from 'zod';
import type {
  SettingRow,
  SettingsRequest,
} from '../../../shared/harness/agentSettings';
import type { AppServer } from './appServer';

const summary = z.object({ name: z.string(), enabled: z.boolean() });
const text = z.string();
const policy = z.object({
  approval_policy: text.nullish().catch(undefined),
  sandbox_mode: text.nullish(),
  default_permissions: text.nullish(),
  sandbox_workspace_write: z
    .object({
      network_access: z.boolean().optional(),
      writable_roots: z.array(text).optional(),
    })
    .nullish(),
  mcp_servers: z
    .record(
      text,
      z.object({
        enabled_tools: z.array(text).nullish(),
        disabled_tools: z.array(text).nullish(),
      }),
    )
    .nullish(),
});
function rules(config: z.infer<typeof policy>, source: string): SettingRow[] {
  const rows: SettingRow[] = [];
  const add = (name: string, value: string | undefined | null) => {
    if (value) rows.push({ name, detail: source + ' · ' + value });
  };
  add('Approval', config.approval_policy);
  add('Sandbox', config.sandbox_mode);
  add('Permission profile', config.default_permissions);
  const workspace = config.sandbox_workspace_write;
  if (workspace?.network_access !== undefined)
    add(
      'Workspace network',
      workspace.network_access ? 'Allowed' : 'Restricted',
    );
  for (const root of workspace?.writable_roots ?? [])
    add('Writable root', root);
  for (const [name, server] of Object.entries(config.mcp_servers ?? {})) {
    for (const tool of server.enabled_tools ?? [])
      add(name + ' · ' + tool, 'Enabled');
    for (const tool of server.disabled_tools ?? [])
      add(name + ' · ' + tool, 'Disabled');
  }
  return rows;
}
export async function codexPolicy(
  app: AppServer,
  cwd: string,
): Promise<SettingRow[]> {
  const { config, layers } = await app.call(
    'config/read',
    { cwd, includeLayers: true },
    z.object({
      config: policy,
      layers: z
        .array(
          z.object({
            name: z.object({ type: text }),
            config: policy,
            disabledReason: text.nullish(),
          }),
        )
        .nullish(),
    }),
  );
  const rows = rules(config, 'Effective configuration');
  for (const l of layers ?? [])
    if (!l.disabledReason) rows.push(...rules(l.config, l.name.type));
  const profiles = await app
    .call(
      'permissionProfile/list',
      { cwd },
      z.object({ data: z.array(z.object({ id: text, allowed: z.boolean() })) }),
    )
    .catch(() => null);
  for (const p of profiles?.data ?? [])
    rows.push({
      name: p.id,
      detail: p.allowed ? 'Available profile' : 'Restricted by policy',
    });
  return rows;
}
export async function codexPlugins(
  app: AppServer,
  cwd: string,
  action?: SettingsRequest['action'],
): Promise<SettingRow[]> {
  const params = { cwds: [cwd] };
  const [layers, plugins, hooks] = await Promise.all([
    app
      .call(
        'config/read',
        { cwd, includeLayers: true },
        z.object({
          layers: z
            .array(
              z.object({
                name: z.object({ type: text, profile: text.nullish() }),
                version: text,
                disabledReason: text.nullish(),
                config: z.object({
                  plugins: z.record(text, z.unknown()).nullish(),
                }),
              }),
            )
            .nullish(),
        }),
      )
      .catch(() => null),
    app
      .call(
        'plugin/installed',
        params,
        z.object({
          marketplaces: z.array(
            z.object({
              name: text,
              plugins: z.array(
                summary.extend({
                  installed: z.boolean(),
                  id: text.optional(),
                  availability: text.optional(),
                  installPolicy: text.optional(),
                  disabledReason: text.nullish(),
                }),
              ),
            }),
          ),
        }),
      )
      .catch(() => null),
    app
      .call(
        'hooks/list',
        params,
        z.object({
          data: z.array(
            z.object({
              hooks: z.array(
                z.object({
                  key: text.optional(),
                  trustStatus: text.optional(),
                  currentHash: text.optional(),
                  eventName: text,
                  handlerType: text,
                  source: text,
                  isManaged: z.boolean(),
                  enabled: z.boolean(),
                }),
              ),
            }),
          ),
        }),
      )
      .catch(() => null),
  ]);
  const rows: SettingRow[] = [];
  const active = layers?.layers?.filter((l) => !l.disabledReason) ?? [];
  const user = active.find((l) => l.name.type === 'user' && !l.name.profile);
  const version = user?.version;
  if (!plugins) rows.push({ name: 'Plugins', detail: 'Catalog unavailable' });
  if (!hooks) rows.push({ name: 'Hooks', detail: 'Catalog unavailable' });
  for (const m of plugins?.marketplaces ?? [])
    for (const p of m.plugins)
      if (p.installed)
        rows.push({
          name: p.name,
          detail: 'Plugin · ' + m.name,
          ...(version &&
          p.id &&
          /^[a-zA-Z0-9_.-]+@[a-zA-Z0-9_.-]+$/.test(p.id) &&
          p.availability === 'AVAILABLE' &&
          p.installPolicy === 'AVAILABLE' &&
          !p.disabledReason &&
          !active.some(
            (l) =>
              l !== user && Object.hasOwn(l.config.plugins ?? {}, p.id ?? ''),
          )
            ? {
                control: {
                  kind: 'plugin' as const,
                  id: p.id,
                  enabled: p.enabled,
                  version,
                },
              }
            : {}),
          status: p.enabled ? 'Enabled' : 'Disabled',
        });
  for (const group of hooks?.data ?? [])
    for (const h of group.hooks)
      rows.push({
        name: h.eventName,
        ...(version &&
        h.key &&
        !/["\\]/.test(h.key) &&
        !h.isManaged &&
        h.source === 'user' &&
        h.currentHash &&
        (h.enabled || h.trustStatus === 'trusted')
          ? {
              control: {
                kind: 'hooks' as const,
                id: h.key,
                enabled: h.enabled,
                version: version + '|' + h.currentHash,
              },
            }
          : {}),
        detail: [
          'Hook',
          h.handlerType,
          h.isManaged ? 'Managed' : h.source,
          ...(h.trustStatus ? [h.trustStatus] : []),
        ].join(' · '),
        status: h.enabled ? 'Enabled' : 'Disabled',
      });
  if (action && action.kind !== 'reload') {
    if (action.kind !== 'hooks' && action.kind !== 'plugin')
      throw new Error('Invalid plugin action.');
    const selected = rows.find(
      (r) =>
        r.control?.kind === action.kind &&
        r.control.id === action.id &&
        r.control.version === action.version,
    );
    if (!selected || !version) throw new Error('Setting unavailable.');
    const prefix = action.kind === 'plugin' ? 'plugins' : 'hooks.state';
    await app.call(
      'config/value/write',
      {
        keyPath: prefix + '.' + JSON.stringify(action.id) + '.enabled',
        value: action.enabled,
        expectedVersion: version,
        mergeStrategy: 'replace',
      },
      z.object({ status: z.literal('ok') }),
    );
    return codexPlugins(app, cwd);
  }
  return rows;
}
const entry = z.object({ name: text, description: text.nullish() });
const page = z.object({
  data: z.array(
    z.object({
      name: text,
      authStatus: text,
      runtimeStatus: text.nullish(),
      tools: z.record(text, entry),
      resources: z.array(entry),
      resourceTemplates: z.array(entry).optional(),
    }),
  ),
  nextCursor: text.nullish(),
});
export async function codexStatus(
  app: AppServer,
  threadId?: string,
  names?: Map<string, string[]>,
): Promise<SettingRow[]> {
  const rows: SettingRow[] = [];
  let cursor: string | null | undefined;
  do {
    const result = await app.call(
      'mcpServerStatus/list',
      {
        detail: 'full',
        ...(threadId ? { threadId } : {}),
        ...(cursor ? { cursor } : {}),
      },
      page,
    );
    for (const server of result.data) {
      const authorize =
        server.runtimeStatus === 'authenticationRequired' ||
        server.authStatus === 'notLoggedIn';
      const tools = Object.values(server.tools);
      names?.set(
        server.name,
        tools.map((t) => t.name),
      );
      rows.push({
        name: server.name,
        detail: 'Managed in configuration',
        status: authorize
          ? 'Sign-in required'
          : (server.runtimeStatus ??
            (tools.length ? 'Tools available' : server.authStatus)),
        authorize: authorize && !!threadId,
        reconnect: true,
        tools: tools.map(
          (t) => t.name + (t.description ? ' · ' + t.description : ''),
        ),
        resources: [
          ...server.resources,
          ...(server.resourceTemplates ?? []),
        ].map((t) => t.name),
      });
    }
    if (cursor && cursor === result.nextCursor) break;
    cursor = result.nextCursor;
  } while (cursor);
  return rows;
}
