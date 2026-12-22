import { it, expect } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  readDynamicTools,
  runTool,
} from '../../../client/harness/codex/dynamicTools';

it('reads trusted absolute programs and passes arguments only through stdin', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'uc-tools-'));
  try {
    await mkdir(join(dir, '.ugly-code'));
    expect(await readDynamicTools(dir)).toEqual([]);
    const path = join(dir, '.ugly-code', 'dynamic-tools.json');
    const spec = {
      name: 'echo_input',
      description: 'Echo',
      inputSchema: { type: 'object' },
      executable: '/bin/cat',
    };
    await writeFile(path, JSON.stringify([spec]));
    const [entry] = await readDynamicTools(dir);
    const text = JSON.stringify({ message: 'hello world', flag: '-n' });
    expect(await runTool(entry.executable, text, dir)).toEqual({
      success: true,
      contentItems: [{ type: 'inputText', text }],
    });
    await writeFile(
      path,
      JSON.stringify([{ ...spec, executable: 'relative' }]),
    );
    await expect(readDynamicTools(dir)).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
