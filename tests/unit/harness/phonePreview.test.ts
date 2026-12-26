import { describe, it, expect } from 'vitest';
import { mkdtemp, writeFile, mkdir, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readPreviewFile } from '../../../client/harness/index/previewFile';
import { loopbackUrl, sourceLocation } from '../../../shared/harness/preview';
import {
  approveTarget,
  localTarget,
} from '../../../client/harness/remote/previewHost';
import { remoteLinks } from '../../../client/harness/remote/remoteLinks';
describe('remote previews', () => {
  it('keeps web links separate from file references', () => {
    expect(
      remoteLinks(
        'See src/api.ts:42:3, file:///tmp/a%20b.html and http://localhost:5173/ui?q=42. https://example.com/index.ts',
      ).map((m) => m.path),
    ).toEqual([
      'src/api.ts:42:3',
      '/tmp/a b.html',
      'http://localhost:5173/ui?q=42',
    ]);
    expect(sourceLocation('src/api.ts:42:3')).toEqual({
      path: 'src/api.ts',
      line: 42,
      column: 3,
    });
    expect(sourceLocation('/repo/src.ts#L42')).toMatchObject({
      path: '/repo/src.ts',
      line: 42,
    });
  });
  it.each([
    'http://localhost:5173',
    'http://127.0.0.1:4321',
    'https://[::1]:4443',
  ])('pins requests to %s', (origin) => {
    const base = approveTarget(origin + '/deep', origin);
    expect(localTarget(base, '/other?x=2').href).toBe(origin + '/other?x=2');
    for (const p of [
      '//example.org/x',
      '/\\example.org',
      'https://example.com/',
      '/ok\n',
    ])
      expect(() => localTarget(base, p)).toThrow();
    expect(() => approveTarget(origin, origin + '9')).toThrow();
  });
  it.each([
    'http://localhost.test',
    'https://127.0.0.1@other',
    'file:///etc',
    'http://127.1',
    'http://localhost:0',
    'https://192.168.1.2',
    'http://user@localhost:8000',
  ])('leaves %s out of the tunnel', (s) => expect(loopbackUrl(s)).toBeNull());
  it('blocks local control ports', () => {
    expect(() =>
      approveTarget('http://localhost:9222', 'http://localhost:9222'),
    ).toThrow();
  });
  it('limits outside reads to exact outputs, rejects symlinks, and chunks binary content', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'code-preview-'));
    try {
      const cwd = join(dir, 'repo');
      await mkdir(cwd);
      const path = join(dir, 'demo.html'),
        other = join(dir, 'secret.txt'),
        asset = join(cwd, 'asset.pdf');
      await writeFile(path, 'demo');
      await writeFile(other, 'no');
      await writeFile(asset, Buffer.alloc(80000, 17));
      const read = (path: string, offset = 0) =>
        readPreviewFile('one', cwd, { path, offset }, async () => [
          join(dir, 'demo.html'),
        ]);
      expect((await read(path)).data).toBe('ZGVtbw==');
      await expect(read(other)).rejects.toThrow('outside');
      await symlink(other, join(cwd, 'link'));
      await expect(read(join(cwd, 'link'))).rejects.toThrow();
      const alias = join(dir, 'alias');
      await symlink(dir, alias, 'dir');
      const claimed = join(alias, 'secret.txt');
      await expect(
        readPreviewFile('one', cwd, { path: claimed, offset: 0 }, async () => [
          claimed,
        ]),
      ).rejects.toThrow('outside');
      await rm(path);
      await symlink(other, path);
      await expect(read(path)).rejects.toThrow();
      const first = await read(asset);
      const bytes = Buffer.from(first.data, 'base64');
      expect(bytes.length).toBe(60 * 1024);
      expect(
        Buffer.from((await read(asset, bytes.length)).data, 'base64').length,
      ).toBe(80000 - bytes.length);
      await expect(read(asset, -1)).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
