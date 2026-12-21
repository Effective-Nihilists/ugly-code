import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, vi } from 'vitest';
import { readGeneratedImage } from '../../../client/harness/index/readGeneratedImage';
import { MAX_FRAME_BYTES } from '../../../shared/harness/remote';

it('reads only bounded chunks in the selected Codex session, without following links', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'images-'));
  vi.stubEnv('CODEX_HOME', dir);
  try {
    const root = join(dir, 'generated_images/s');
    await mkdir(root, { recursive: true });
    const original = Buffer.alloc(75000, 1);
    await writeFile(join(root, 'a.png'), original);
    await symlink(join(root, 'a.png'), join(root, 'link.png'));
    const chunk = await readGeneratedImage('s', 'a.png', 0);
    expect(chunk.data.length).toBeLessThan(MAX_FRAME_BYTES - 2048);
    const first = Buffer.from(chunk.data, 'base64');
    const second = await readGeneratedImage('s', 'a.png', first.length);
    expect(
      Buffer.concat([first, Buffer.from(second.data, 'base64')]).equals(
        original,
      ),
    ).toBe(true);
    await expect(readGeneratedImage('s', 'link.png', 0)).rejects.toThrow();
    await expect(readGeneratedImage('s', '../s/a.png', 0)).rejects.toThrow();
    await expect(readGeneratedImage('../s', 'a.png', 0)).rejects.toThrow();
  } finally {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
});
