// Home can manage preferences before any session is open. Never start a
// conversation, and never return the contents of a configuration file.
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
import { agentFiles } from './agentFiles';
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
  if (request.change) throw new Error('Agent controls unavailable.');
  const dir =
    harness === 'codex'
      ? codexHomeDir(process.env, home)
      : (process.env.CLAUDE_CONFIG_DIR ?? join(home, '.claude'));
  if (request.section === 'skills') {
    const rows = await agentFiles(harness, home, home, dir, true);
    return rows.filter((r) => r.detail === 'Personal');
  }
  const name = harness === 'codex' ? 'config.toml' : '.claude.json';
  const path = join(
    harness === 'codex' ? dir : (process.env.CLAUDE_CONFIG_DIR ?? home),
    name,
  );
  try {
    return (await stat(path)).isFile()
      ? [{ name, path, detail: 'Personal MCP configuration' }]
      : [];
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}
