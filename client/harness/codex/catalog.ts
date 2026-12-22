import { z } from 'zod';
import type { SettingRow } from '../../../shared/harness/agentSettings';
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
): Promise<SettingRow[]> {
  const params = { cwds: [cwd] };
  const [plugins, hooks] = await Promise.all([
    app
      .call(
        'plugin/installed',
        params,
        z.object({
          marketplaces: z.array(
            z.object({
              name: text,
              plugins: z.array(summary.extend({ installed: z.boolean() })),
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
  if (!plugins) rows.push({ name: 'Plugins', detail: 'Catalog unavailable' });
  if (!hooks) rows.push({ name: 'Hooks', detail: 'Catalog unavailable' });
  for (const m of plugins?.marketplaces ?? [])
    for (const p of m.plugins)
      if (p.installed)
        rows.push({
          name: p.name,
          detail: 'Plugin · ' + m.name,
          status: p.enabled ? 'Enabled' : 'Disabled',
        });
  for (const group of hooks?.data ?? [])
    for (const h of group.hooks)
      rows.push({
        name: h.eventName,
        detail: [
          'Hook',
          h.handlerType,
          h.isManaged ? 'Managed' : h.source,
        ].join(' · '),
        status: h.enabled ? 'Enabled' : 'Disabled',
      });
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
