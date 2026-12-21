import { it, expect } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentFiles } from '../../../client/harness/index/agentFiles';

it('lists only existing settings and skills for the selected agent without reading secrets', async () => {
  const home = await mkdtemp(join(tmpdir(), 'agent-files-'));
  try {
    const cwd = join(home, 'project');
    const personal = join(home, 'custom');
    const skill = join(cwd, '.claude/skills/design');
    await mkdir(skill, { recursive: true });
    await mkdir(personal);
    await writeFile(join(skill, 'SKILL.md'), 'design');
    await writeFile(join(personal, 'settings.json'), 'secret');
    await writeFile(join(cwd, '.mcp.json'), 'secret');
    expect(await agentFiles('claude', cwd, home, personal, false)).toEqual([
      {
        name: 'settings.json',
        detail: 'Personal',
        path: join(personal, 'settings.json'),
      },
      {
        name: '.mcp.json',
        detail: 'Project · MCP',
        path: join(cwd, '.mcp.json'),
      },
    ]);
    expect(await agentFiles('claude', cwd, home, personal, true)).toEqual([
      { name: 'design', detail: 'Project', path: join(skill, 'SKILL.md') },
    ]);
    expect(await agentFiles('codex', cwd, home, personal, true)).toEqual([]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
