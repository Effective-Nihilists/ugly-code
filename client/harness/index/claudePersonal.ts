import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import {
  endpoint,
  type SettingsRequest,
} from '../../../shared/harness/agentSettings';

export const simpleHttp = z
  .object({ type: z.literal('http'), url: endpoint })
  .strict();
export const personalConfig = z.looseObject({
  permissions: z
    .looseObject({
      defaultMode: z.string().optional(),
      allow: z.array(z.string()).optional(),
      ask: z.array(z.string()).optional(),
      deny: z.array(z.string()).optional(),
    })
    .optional(),
  hooks: z.record(z.string(), z.unknown()).optional(),
  disableAllHooks: z.boolean().optional(),
  enabledPlugins: z.record(z.string(), z.boolean()).optional(),
});
export const modes = ['allow', 'ask', 'deny'] as const;
export const revision = (text: string) =>
  createHash('sha256').update(text).digest('hex');

// Only update existing user-owned files. Recheck immediately before atomic
// replacement so a stale panel cannot overwrite another settings edit.
async function update(path: string, mutate: (text: string) => unknown) {
  const info = await lstat(path);
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    (process.getuid && process.getuid() !== info.uid)
  )
    throw new Error('Open configuration to edit.');
  const text = await readFile(path, 'utf8');
  const result = mutate(text);
  const tmp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(tmp, JSON.stringify(result, null, 2) + '\n', {
      mode: 0o600,
      flag: 'wx',
    });
    if (
      (await readFile(path, 'utf8')) !== text ||
      (await lstat(path)).ino !== info.ino
    )
      throw new Error('Configuration changed.');
    await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true });
  }
}

export async function editClaudeUrl(path: string, id: string, url: string) {
  await update(path, (text) => {
    const data = z
      .looseObject({ mcpServers: z.record(z.string(), z.unknown()) })
      .parse(JSON.parse(text));
    const server = simpleHttp.parse(data.mcpServers[id]);
    data.mcpServers[id] = { ...server, url: endpoint.parse(url) };
    return data;
  });
}

export async function applyClaudeControl(action: SettingsRequest['action']) {
  if (!action || !('version' in action)) return;
  if (action.kind === 'mcpTool') throw new Error('Invalid setting.');
  const dir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
  await update(join(dir, 'settings.json'), (text) => {
    if (action.version !== revision(text))
      throw new Error('Configuration changed.');
    const config = personalConfig.parse(JSON.parse(text));
    if (action.kind === 'permission') {
      const rules = config.permissions;
      if (!rules || !modes.some((mode) => rules[mode]?.includes(action.id)))
        throw new Error('Unknown tool.');
      for (const mode of modes) {
        if (rules[mode])
          rules[mode] = rules[mode].filter((tool) => tool !== action.id);
      }
      if (action.mode !== 'inherit')
        (rules[action.mode] ??= []).push(action.id);
    } else if (action.kind === 'plugin') {
      if (
        !config.enabledPlugins ||
        !Object.hasOwn(config.enabledPlugins, action.id)
      )
        throw new Error('Unknown plugin.');
      config.enabledPlugins[action.id] = action.enabled;
    } else {
      if (action.id !== 'hooks') throw new Error('Unknown hook setting.');
      config.disableAllHooks = !action.enabled;
    }
    return config;
  });
}
