import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { personalConfig, revision, modes } from './claudePersonal';
import type {
  SettingRow,
  SettingsRequest,
} from '../../../shared/harness/agentSettings';
import type { HarnessKind } from '../../../shared/harness/types';
import { agentFiles } from './agentFiles';
import { codexHomeDir } from './codexSessions';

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
      const text = await readFile(file.path, 'utf8');
      const data = personalConfig.parse(JSON.parse(text));
      const version = file.detail === 'Personal' ? revision(text) : undefined;
      if (section === 'permissions' && data.permissions) {
        const p = data.permissions;
        if (p.defaultMode)
          rows.push({
            name: 'Default mode',
            detail: file.detail + ' · ' + p.defaultMode,
          });
        // Never forward arbitrary command patterns from permission rules.
        for (const rule of modes) {
          for (const entry of p[rule] ?? []) {
            const tool = /^([A-Za-z0-9_-]+)/.exec(entry)?.[1];
            if (tool)
              rows.push({
                name: tool,
                ...(version &&
                entry === tool &&
                /^[A-Za-z][A-Za-z0-9_-]{0,149}$/.test(tool)
                  ? {
                      control: {
                        kind: 'permission' as const,
                        id: tool,
                        mode: rule,
                        version,
                      },
                    }
                  : {}),
                detail:
                  file.detail +
                  ' · ' +
                  rule +
                  (entry !== tool ? ' · scoped rule' : ''),
              });
          }
        }
      } else if (section === 'plugins') {
        if (version)
          rows.push({
            name: 'Non-managed hooks',
            detail: 'Personal · All hook events',
            status: data.disableAllHooks ? 'Disabled' : 'Enabled',
            control: {
              kind: 'hooks',
              id: 'hooks',
              enabled: !data.disableAllHooks,
              version,
            },
          });
        for (const [name, enabled] of Object.entries(data.enabledPlugins ?? {}))
          rows.push({
            name,
            detail: file.detail + ' · Plugin',
            ...(version && name
              ? {
                  control: {
                    kind: 'plugin' as const,
                    id: name,
                    enabled,
                    version,
                  },
                }
              : {}),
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
