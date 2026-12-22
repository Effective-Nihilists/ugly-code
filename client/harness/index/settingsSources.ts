import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type {
  SettingRow,
  SettingsRequest,
} from '../../../shared/harness/agentSettings';
import type { HarnessKind } from '../../../shared/harness/types';
import { agentFiles } from './agentFiles';
import { codexHomeDir } from './codexSessions';

const config = z.object({
  permissions: z
    .object({
      defaultMode: z.string().optional(),
      allow: z.array(z.string()).optional(),
      ask: z.array(z.string()).optional(),
      deny: z.array(z.string()).optional(),
    })
    .optional(),
  hooks: z.record(z.string(), z.unknown()).optional(),
  enabledPlugins: z.record(z.string(), z.boolean()).optional(),
});
export async function settingsSources(
  harness: HarnessKind,
  section: SettingsRequest['section'],
  cwd?: string,
): Promise<SettingRow[]> {
  const home = homedir();
  const dir =
    harness === 'codex'
      ? codexHomeDir(process.env, home)
      : (process.env.CLAUDE_CONFIG_DIR ?? join(home, '.claude'));
  const files = await agentFiles(
    harness,
    cwd ?? home,
    home,
    dir,
    section === 'skills',
  );
  const rows: SettingRow[] = [];
  for (const file of files) {
    if (!file.path || (!cwd && file.detail !== 'Personal')) continue;
    if (section === 'skills' || section === 'context') {
      if (section === 'skills' || file.name.endsWith('.md')) rows.push(file);
      continue;
    }
    if (
      !['settings.json', 'settings.local.json', 'config.toml'].includes(
        file.name,
      )
    )
      continue;
    rows.push(file);
    if (harness !== 'claude') continue;
    try {
      const data = config.parse(JSON.parse(await readFile(file.path, 'utf8')));
      if (section === 'permissions' && data.permissions) {
        const p = data.permissions;
        if (p.defaultMode)
          rows.push({
            name: 'Default mode',
            detail: file.detail + ' · ' + p.defaultMode,
          });
        // Never forward arbitrary command patterns from permission rules.
        for (const rule of ['allow', 'ask', 'deny'] as const) {
          for (const entry of p[rule] ?? []) {
            const tool = /^([A-Za-z0-9_-]+)/.exec(entry)?.[1];
            if (tool)
              rows.push({
                name: tool,
                detail:
                  file.detail +
                  ' · ' +
                  rule +
                  (entry !== tool ? ' · scoped rule' : ''),
              });
          }
        }
      } else if (section === 'plugins') {
        for (const [name, enabled] of Object.entries(data.enabledPlugins ?? {}))
          rows.push({
            name,
            detail: file.detail + ' · Plugin',
            status: enabled ? 'Enabled' : 'Disabled',
          });
        for (const name of Object.keys(data.hooks ?? {}))
          rows.push({ name, detail: file.detail + ' · Hook' });
      }
    } catch {
      rows.push({ name: file.name, detail: 'Could not inspect configuration' });
    }
  }
  return rows;
}
