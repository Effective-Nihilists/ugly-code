import { applyClaudeControl } from '../index/claudePersonal';
import type {
  SettingRow,
  SettingsRequest,
} from '../../../shared/harness/agentSettings';
import { settingsSources } from '../index/settingsSources';
import type { QueryLike } from './SessionProxy';

export async function claudeSettings(
  q: QueryLike | undefined,
  cwd: string,
  mode: string | undefined,
  { section, change, action }: SettingsRequest,
): Promise<SettingRow[]> {
  await applyClaudeControl(action);
  if (section === 'context') {
    const init = await q?.initializationResult?.().catch(() => null);
    let styles = init?.available_output_styles ?? [];
    if (action?.kind === 'reload' || action?.kind === 'style')
      styles =
        (await q?.reloadOutputStyles?.())?.available_output_styles ?? styles;
    if (action?.kind === 'style') {
      if (!styles.includes(action.id) || !q?.updateSettings)
        throw new Error('Output style unavailable.');
      await q.updateSettings('localSettings', { outputStyle: action.id });
    }
    const usage = await q?.getContextUsage();
    if (!usage) return settingsSources('claude', section, cwd);
    return [
      ...(init
        ? [
            {
              name: 'Output style',
              detail: 'At launch · ' + init.output_style,
              ...(q?.updateSettings ? { styles } : {}),
            },
          ]
        : []),
      ...usage.categories.map((c) => ({
        name: c.name,
        detail: c.tokens.toLocaleString() + ' tokens · ' + c.kind,
      })),
      ...usage.memoryFiles.map((m) => ({
        name: m.path.split('/').pop() ?? 'Memory',
        path: m.path,
        detail: m.type + ' · ' + m.tokens.toLocaleString() + ' tokens',
      })),
      ...usage.mcpTools
        .slice()
        .sort((a, b) => b.tokens - a.tokens)
        .map((m) => ({
          name: m.name,
          detail: m.serverName + ' · ' + m.tokens.toLocaleString() + ' tokens',
        })),
    ];
  }
  if (section === 'skills' || section === 'plugins') {
    const rows = await settingsSources('claude', section, cwd);
    if (action?.kind === 'reload') {
      if (section === 'skills' && q?.reloadSkills) {
        const result = await q.reloadSkills();
        for (const skill of result.skills)
          if (!rows.some((row) => row.name === skill.name))
            rows.push({ name: skill.name, detail: 'Loaded by Claude' });
      } else if (section === 'plugins' && q?.reloadPlugins) {
        const result = await q.reloadPlugins({ refuseIfBusy: true });
        if (result.error_count || result.held)
          throw new Error('Plugin reload incomplete.');
        for (const plugin of result.plugins)
          rows.push({ name: plugin.name, detail: 'Loaded by Claude' });
      } else throw new Error('Reload unavailable.');
    }
    return rows;
  }
  if (section === 'permissions') {
    const rows = await settingsSources('claude', section, cwd);
    if (mode) rows.unshift({ name: 'Current mode', detail: mode });
    return rows;
  }
  if (!q?.mcpServerStatus) throw new Error('MCP settings unavailable.');
  let list = await q.mcpServerStatus();
  if (change || action) {
    const id = change?.id ?? (action && 'id' in action ? action.id : '');
    const server = list.find((s) => s.name === id);
    if (!server || server.scope === 'managed' || server.source === 'managed')
      throw new Error('Server unavailable.');
    if (change && q.toggleMcpServer)
      await q.toggleMcpServer(id, change.enabled);
    else if (action?.kind === 'reconnect' && q.reconnectMcpServer)
      await q.reconnectMcpServer(id);
    else if (action?.kind === 'rule' && q.setMcpPermissionModeOverride) {
      const result = await q.setMcpPermissionModeOverride(
        id,
        action.mode === 'inherit' ? null : action.mode,
      );
      if (result.warning) throw new Error('Rule could not be confirmed.');
    } else throw new Error('Action unavailable.');
    list = await q.mcpServerStatus();
  }
  return list.map(({ name, status, scope, source, tools }) => {
    const managed = scope === 'managed' || source === 'managed';
    return {
      name,
      detail: managed ? 'Managed · Read-only' : (scope ?? source ?? status),
      ...(scope || source ? { status } : {}),
      ...(tools
        ? {
            tools: tools.map(
              (t) => t.name + (t.description ? ' · ' + t.description : ''),
            ),
          }
        : {}),
      ...(q.toggleMcpServer && !managed
        ? { enabled: status !== 'disabled' }
        : {}),
      ...(q.reconnectMcpServer && !managed ? { reconnect: true } : {}),
      ...(q.setMcpPermissionModeOverride && !managed ? { rule: true } : {}),
    };
  });
}
