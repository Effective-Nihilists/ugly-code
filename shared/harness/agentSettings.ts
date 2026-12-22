import { z } from 'zod';

export const SettingsSection = z.enum([
  'mcp',
  'skills',
  'files',
  'permissions',
  'plugins',
  'context',
]);
export type Section = z.infer<typeof SettingsSection>;
export const SettingsRead = z
  .object({ section: SettingsSection.exclude(['files']) })
  .strict();
export const ClaudeLimit = z.number().positive().nullable();
const mode = z.enum(['allow', 'ask', 'deny', 'inherit']);
const toolControl = z.object({
  kind: z.literal('mcpTool'),
  id: z.string().min(1),
  tool: z.string().min(1),
  enabled: z.boolean(),
  version: z.string().min(1),
});
const control = z.discriminatedUnion('kind', [
  toolControl,
  z.object({
    kind: z.enum(['plugin', 'hooks']),
    id: z.string().min(1),
    enabled: z.boolean(),
    version: z.string().min(1),
  }),
  z.object({
    kind: z.literal('permission'),
    id: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,149}$/),
    mode,
    version: z.string().min(1),
  }),
]);
export type SettingControl = z.infer<typeof control>;
export const SettingsRows = z.array(
  z.object({
    name: z.string(),
    detail: z.string(),
    path: z.string().optional(),
    enabled: z.boolean().optional(),
    status: z.string().optional(),
    toolControls: z.array(toolControl).optional(),
    tools: z.array(z.string()).optional(),
    resources: z.array(z.string()).optional(),
    reconnect: z.boolean().optional(),
    authorizationUrl: z.string().optional(),
    authorize: z.boolean().optional(),
    removable: z.boolean().optional(),
    editable: z.boolean().optional(),
    styles: z.array(z.string()).optional(),
    nextLimitUsd: ClaudeLimit.optional(),
    control: control.optional(),
    rule: z.boolean().optional(),
  }),
);
export type SettingRow = z.infer<typeof SettingsRows>[number];

const id = z.string().min(1);
const server = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,100}$/)
  .refine((name) => !['__proto__', 'constructor', 'prototype'].includes(name));
export const endpoint = z.url().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash
  );
});
export const SettingsRequest = SettingsRead.extend({
  change: z.object({ id, enabled: z.boolean() }).optional(),
  action: z
    .discriminatedUnion('kind', [
      ...control.options,
      z.object({ kind: z.enum(['add', 'edit']), id: server, url: endpoint }),
      z.object({ kind: z.enum(['remove', 'reconnect', 'authorize']), id }),
      z.object({
        kind: z.literal('rule'),
        id,
        mode: z.enum(['default', 'auto', 'inherit']),
      }),
      z.object({ kind: z.literal('style'), id }),
      z.object({ kind: z.literal('reload') }),
      z.object({ kind: z.literal('claudeLimit'), usd: ClaudeLimit }),
    ])
    .optional(),
}).refine(({ section, change, action }) => {
  if (change) return !action && (section === 'skills' || section === 'mcp');
  if (!action) return true;
  if (action.kind === 'plugin' || action.kind === 'hooks')
    return section === 'plugins';
  if (action.kind === 'permission' || action.kind === 'claudeLimit')
    return section === 'permissions';
  if (action.kind === 'reload')
    return ['context', 'skills', 'plugins'].includes(section);
  return action.kind === 'style' ? section === 'context' : section === 'mcp';
});
export type SettingsRequest = z.infer<typeof SettingsRequest>;

// Only a read request is accepted over the relay. Never relay local paths or controls.
export function phoneSettings(value: unknown): SettingRow[] {
  return SettingsRows.parse(value).map(
    ({ name, detail, status, tools, resources, enabled }) => ({
      name,
      detail,
      status:
        status ??
        (enabled === undefined ? undefined : enabled ? 'Enabled' : 'Disabled'),
      tools,
      resources,
    }),
  );
}
