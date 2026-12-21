// List paths only. Agent configuration can contain credentials.
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { SettingRow } from '../../../shared/harness/agentSettings';
import type { HarnessKind } from '../../../shared/harness/types';

export async function agentFiles(
  harness: HarnessKind,
  cwd: string,
  home: string,
  agentHome: string,
  skills: boolean,
): Promise<SettingRow[]> {
  const codex = harness === 'codex';
  const project = join(cwd, codex ? '.codex' : '.claude');
  const roots: [string, string][] = [
    [agentHome, 'Personal'],
    [project, 'Project'],
  ];
  const rows: SettingRow[] = [];
  const paths = new Set<string>();
  async function add(
    path: string,
    name: string,
    detail: string,
  ): Promise<void> {
    if (paths.has(path)) return;
    try {
      if ((await stat(path)).isFile()) {
        paths.add(path);
        rows.push({ name, detail, path });
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  if (skills) {
    if (codex)
      roots.push(
        [join(home, '.agents'), 'Personal'],
        [join(cwd, '.agents'), 'Project'],
      );
    for (const [root, detail] of roots) {
      const dir = join(root, 'skills');
      const names = await readdir(dir, { withFileTypes: true }).catch(
        (e: unknown) => {
          if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
          throw e;
        },
      );
      for (const entry of names) {
        if (
          entry.name.startsWith('.') ||
          (!entry.isDirectory() && !entry.isSymbolicLink())
        )
          continue;
        await add(join(dir, entry.name, 'SKILL.md'), entry.name, detail);
      }
    }
  } else {
    const config = codex ? 'config.toml' : 'settings.json';
    const instructions = codex ? 'AGENTS.md' : 'CLAUDE.md';
    for (const [root, detail] of roots) {
      await add(join(root, config), config, detail);
      await add(join(root, instructions), instructions, detail);
    }
    await add(join(cwd, instructions), instructions, 'Project');
    if (!codex) {
      await add(
        join(project, 'settings.local.json'),
        'settings.local.json',
        'Project · local',
      );
      await add(join(cwd, '.mcp.json'), '.mcp.json', 'Project · MCP');
    }
  }
  return rows;
}
