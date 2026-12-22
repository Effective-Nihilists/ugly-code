import {
  realpath,
  mkdtemp,
  mkdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, vi } from 'vitest';
import {
  readChatPreview,
  readGeneratedImage,
} from '../../../client/harness/index/readGeneratedImage';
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

it('previews a sibling image only for its exact assistant link, including from a parent workspace', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'preview-')));
  try {
    const cwd = join(root, 'project');
    const path = join(root, 'previews', 'my phone.png');
    await mkdir(cwd);
    await mkdir(join(root, 'previews'));
    await writeFile(path, 'abc');
    const text = '[Mobile preview](../previews/my%20phone.png)';
    const messages = async () => [{ kind: 'assistant', text }];
    expect((await readChatPreview(path, cwd, 0, messages)).data).toEqual(
      'YWJj',
    );
    expect(
      (
        await readChatPreview(
          join(root, '..', 'previews', 'my phone.png'),
          root,
          1,
          messages,
        )
      ).data,
    ).toEqual('YmM=');
    await expect(
      readChatPreview(path, cwd, 0, async () => [{ kind: 'user', text }]),
    ).rejects.toThrow('not linked');
    await expect(
      readChatPreview(path + 'x.png', cwd, 0, messages),
    ).rejects.toThrow('not linked');
    await expect(
      readChatPreview(path + '.txt', cwd, 0, messages),
    ).rejects.toThrow('Invalid');
    const link = join(cwd, 'link.png');
    await symlink(path, link);
    await expect(readChatPreview(link, cwd, 0, messages)).rejects.toThrow(
      'Invalid',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
