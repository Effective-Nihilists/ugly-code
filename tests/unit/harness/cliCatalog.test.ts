import { expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { cliCatalog } from '../../../client/harness/proxy/cliCatalog';
import { cliRequestOf } from '../../../shared/harness/cliRequest';
import { groupToolRuns } from '../../../client/harness/ui/toolText';

it('discovers current launchers, respects PATH precedence and does not run or share paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'catalog '));
  try {
    const shims = join(dir, 'tool-shims');
    mkdirSync(shims);
    for (const name of ['gh', 'new-tool', 'minio', 'bad name'])
      writeFileSync(join(shims, name), '', { mode: 0o755 });
    writeFileSync(join(dir, 'gh'), '', { mode: 0o755 });
    const catalog = cliCatalog([dir, shims].join(delimiter));
    expect(catalog).toContain('gh [on PATH]');
    expect(catalog).toContain('new-tool [on demand]');
    expect(catalog).not.toContain(dir);
    expect(catalog).not.toMatch(/minio|bad name|ffmpeg/);
    expect(cliCatalog(shims)).toContain('gh [on demand]');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it('keeps completed requests visible and rejects spoofed and incomplete cards', () => {
  const item = {
    kind: 'tool' as const,
    name: 'mcp__ugly_files__cli_request',
    id: 'test',
    turn: 1,
    status: 'done' as const,
    paths: [],
    input: { command: 'fd', reason: 'Search files' },
  };
  expect(cliRequestOf(item)).toEqual(item.input);
  expect(groupToolRuns([item])[0].kind).toBe('item');
  expect(cliRequestOf({ ...item, stopped: true })).toBeNull();
  expect(cliRequestOf({ ...item, status: 'error' })).toBeNull();
  expect(
    cliRequestOf({ ...item, name: 'mcp__another__cli_request' }),
  ).toBeNull();
  for (const command of ['bad arg', '../foo', '--help', 'foo;sh', ''])
    expect(
      cliRequestOf({ ...item, input: { ...item.input, command } }),
    ).toBeNull();
});
