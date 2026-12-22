// Home can manage preferences before any session is open. Never start a
// conversation, and never return the contents of a configuration file.
import {
  applyClaudeControl,
  simpleHttp,
  editClaudeUrl,
} from './claudePersonal';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { stat } from 'node:fs/promises';
import type { HarnessKind } from '../../../shared/harness/types';
import type {
  SettingsRequest,
  SettingRow,
} from '../../../shared/harness/agentSettings';
import { isAbsoluteCliPath } from '../../../shared/harness/cliPath';
import { detectCodexCli } from '../../studio/agent/codexCliDetect';
import { codexSettings } from '../codex/agentSettings';
import { startAppServer } from '../codex/appServer';
import { envWithoutSecrets } from '../proxy/envSecret';
import { settingsSources } from './settingsSources';
import { detectClaudeCli } from '../../studio/agent/claudeCliDetect';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { codexHomeDir } from './codexSessions';

export async function personalSettings(
  harness: HarnessKind,
  request: SettingsRequest,
): Promise<SettingRow[]> {
  const home = homedir();
  if (harness === 'codex') {
    const bin = await detectCodexCli();
    if (bin && isAbsoluteCliPath(bin)) {
      const app = startAppServer({
        bin,
        cwd: home,
        env: envWithoutSecrets(process.env),
      });
      try {
        await app.initialize();
        return await codexSettings(app, home, request);
      } finally {
        await app.close().catch(() => undefined);
      }
    }
  }
  if (request.change || (harness === 'codex' && request.action))
    throw new Error('Agent controls unavailable.');
  const dir =
    harness === 'codex'
      ? codexHomeDir(process.env, home)
      : (process.env.CLAUDE_CONFIG_DIR ?? join(home, '.claude'));
  if (harness === 'claude') await applyClaudeControl(request.action);
  if (request.section !== 'mcp')
    return settingsSources(harness, request.section);
  const name = harness === 'codex' ? 'config.toml' : '.claude.json';
  const path = join(
    harness === 'codex' ? dir : (process.env.CLAUDE_CONFIG_DIR ?? home),
    name,
  );
  if (harness === 'claude') {
    const editable = new Set<string>();
    const list = async () => {
      editable.clear();
      try {
        const file = z
          .object({ mcpServers: z.record(z.string(), z.unknown()).optional() })
          .parse(JSON.parse(await readFile(path, 'utf8')));
        for (const [id, server] of Object.entries(file.mcpServers ?? {}))
          if (
            simpleHttp.safeParse(server).success &&
            /^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/.test(id)
          )
            editable.add(id);
        return Object.keys(file.mcpServers ?? {});
      } catch (e) {
        // Keep the file accessible for repair, but never mutate malformed settings.
        if (
          !request.action &&
          (e instanceof SyntaxError || e instanceof z.ZodError)
        )
          return [];
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw e;
      }
    };
    let names = await list();
    const a = request.action;
    if (a?.kind === 'edit') {
      if (!editable.has(a.id)) throw new Error('Invalid server selection.');
      await editClaudeUrl(path, a.id, a.url);
      names = await list();
    } else if (a) {
      const cli = await detectClaudeCli(null);
      if (
        !cli ||
        !isAbsoluteCliPath(cli) ||
        !('id' in a) ||
        !/^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/.test(a.id)
      )
        throw new Error('Claude MCP unavailable.');
      const args =
        a.kind === 'authorize' && editable.has(a.id)
          ? ['login', a.id]
          : a.kind === 'add' && !names.includes(a.id)
            ? ['add', '--scope', 'user', '--transport', 'http', a.id, a.url]
            : a.kind === 'remove' && names.includes(a.id)
              ? ['remove', '--scope', 'user', a.id]
              : null;
      if (!args) throw new Error('Invalid server selection.');
      await promisify(execFile)(cli, ['mcp', ...args], {
        cwd: home,
        env: envWithoutSecrets(process.env),
        timeout: a.kind === 'authorize' ? 120000 : 15000,
      }).catch(() => {
        throw new Error('Claude MCP update failed.');
      });
      names = await list();
      if (names.includes(a.id) !== (a.kind !== 'remove'))
        throw new Error('Could not confirm update.');
    }
    return [
      ...names.map((name) => ({
        name,
        detail: 'Personal',
        removable: true,
        ...(editable.has(name) ? { editable: true, authorize: true } : {}),
      })),
      ...((await stat(path).catch(() => null))?.isFile()
        ? [{ name, path, detail: 'Personal MCP configuration' }]
        : []),
    ];
  }
  try {
    return (await stat(path)).isFile()
      ? [{ name, path, detail: 'Personal MCP configuration' }]
      : [];
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}
