import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { resolveInside } from '../../../client/harness/native/containment';
import { listTree } from '../../../client/harness/native/listTree';
import {
  MAX_CODE_FILE_BYTES,
  readCodeFile,
  type CodeFs,
} from '../../../client/harness/native/readCodeFile';
import { decodeFile } from '../../../client/harness/native/textDecode';

describe('resolveInside (real-path containment)', () => {
  it('refuses a symlink inside the repo that points outside, allows one that stays inside', async () => {
    const base = await mkdtemp(join(tmpdir(), 'ugly-contain-'));
    const repo = join(base, 'repo');
    const outside = join(base, 'outside');
    await mkdir(join(repo, 'src'), { recursive: true });
    await mkdir(outside);
    await writeFile(join(outside, 'secret.txt'), 's');
    await writeFile(join(repo, 'src', 'a.ts'), 'a');
    await symlink(outside, join(repo, 'link-out'));
    await symlink(join(repo, 'src'), join(repo, 'link-in'));
    await symlink(join(outside, 'secret.txt'), join(repo, 'file-out'));
    const rp = (p: string): Promise<string> => realpath(p);

    expect(
      await resolveInside(join(repo, 'link-out', 'secret.txt'), repo, rp),
    ).toBeNull();
    expect(await resolveInside(join(repo, 'link-out'), repo, rp)).toBeNull();
    expect(await resolveInside(join(repo, 'file-out'), repo, rp)).toBeNull();
    expect(await resolveInside(join(repo, 'link-in', 'a.ts'), repo, rp)).toBe(
      await realpath(join(repo, 'src', 'a.ts')),
    );
    expect(
      await resolveInside(join(repo, 'src', 'a.ts'), repo, rp),
    ).not.toBeNull();
    expect(await resolveInside(join(repo, 'missing.ts'), repo, rp)).toBeNull();
    expect(
      await resolveInside(join(outside, 'secret.txt'), repo, rp),
    ).toBeNull();
  });

  it('compares against the real cwd when the cwd itself is under a link', async () => {
    const base = await mkdtemp(join(tmpdir(), 'ugly-contain-'));
    await mkdir(join(base, 'real'));
    await writeFile(join(base, 'real', 'a.ts'), 'a');
    await symlink(join(base, 'real'), join(base, 'cwdlink'));
    const rp = (p: string): Promise<string> => realpath(p);
    expect(
      await resolveInside(
        join(base, 'cwdlink', 'a.ts'),
        join(base, 'cwdlink'),
        rp,
      ),
    ).toBe(await realpath(join(base, 'real', 'a.ts')));
  });
});

describe('decodeFile (when editing is safe)', () => {
  const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
  it('plain UTF-8 with LF is editable', () => {
    expect(decodeFile(enc('a\nb\n'))).toEqual({
      text: 'a\nb\n',
      editable: true,
    });
  });
  it('invalid UTF-8 opens read-only', () => {
    expect(decodeFile(new Uint8Array([0x61, 0xff, 0x62])).editable).toBe(false);
  });
  it('a BOM opens read-only', () => {
    expect(decodeFile(new Uint8Array([0xef, 0xbb, 0xbf, 0x61])).editable).toBe(
      false,
    );
  });
  it('CRLF endings open read-only', () => {
    expect(decodeFile(enc('a\r\nb\r\n')).editable).toBe(false);
  });
});

/** CodeFs over the real disk, with every call recorded. */
function diskFs(): CodeFs & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    realpath: (p) => realpath(p),
    stat: async (p) => {
      const s = await lstat(await realpath(p));
      return { isFile: s.isFile(), size: s.size, mtimeMs: s.mtimeMs };
    },
    readFileBytes: async (p) => {
      reads.push(p);
      return new Uint8Array(await readFile(p));
    },
    readdir: async (p) =>
      (await readdir(p, { withFileTypes: true })).map((e) => ({
        name: e.name,
        isDirectory: e.isDirectory(),
      })),
  };
}

describe('readCodeFile (shared by the Code view and the phone)', () => {
  it('reads a text file inside the cwd', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'ugly-read-'));
    await writeFile(join(repo, 'a.ts'), 'const a = 1;\n');
    const r = await readCodeFile(diskFs(), join(repo, 'a.ts'), repo);
    expect(r).toMatchObject({
      kind: 'text',
      text: 'const a = 1;\n',
      editable: true,
    });
  });

  it('readFile outside the session is blocked: .. and a symlink out are never read', async () => {
    const base = await mkdtemp(join(tmpdir(), 'ugly-read-'));
    const repo = join(base, 'repo');
    await mkdir(repo);
    await writeFile(join(base, 'x'), 'secret');
    await symlink(join(base, 'x'), join(repo, 'link'));
    const fs = diskFs();
    const readSpy = vi.spyOn(fs, 'readFileBytes');
    expect(await readCodeFile(fs, `${repo}/../x`, repo)).toEqual({
      kind: 'blocked',
      reason: 'outside',
    });
    expect(await readCodeFile(fs, join(repo, 'link'), repo)).toEqual({
      kind: 'blocked',
      reason: 'outside',
    });
    expect(readSpy).not.toHaveBeenCalled();
  });

  it('NUL bytes mean binary, over the limit means large, a folder is unreadable', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'ugly-read-'));
    await writeFile(join(repo, 'b.bin'), new Uint8Array([0x61, 0, 0x62]));
    await mkdir(join(repo, 'dir'));
    const fs = diskFs();
    expect(await readCodeFile(fs, join(repo, 'b.bin'), repo)).toEqual({
      kind: 'blocked',
      reason: 'binary',
    });
    expect(await readCodeFile(fs, join(repo, 'dir'), repo)).toEqual({
      kind: 'blocked',
      reason: 'unreadable',
    });
    const big: CodeFs = {
      ...fs,
      stat: async () => ({
        isFile: true,
        size: MAX_CODE_FILE_BYTES + 1,
        mtimeMs: 1,
      }),
    };
    await writeFile(join(repo, 'big.txt'), 'x');
    expect(await readCodeFile(big, join(repo, 'big.txt'), repo)).toEqual({
      kind: 'blocked',
      reason: 'large',
    });
  });
});

describe('listTree (shared by the Code tree and the phone)', () => {
  it('skips the ignored names and lists folders first, then by name', async () => {
    const fs: Pick<CodeFs, 'readdir'> = {
      readdir: async () => [
        { name: 'b.ts', isDirectory: false },
        { name: 'node_modules', isDirectory: true },
        { name: 'src', isDirectory: true },
        { name: '.git', isDirectory: true },
        { name: 'a.ts', isDirectory: false },
        { name: '.DS_Store', isDirectory: false },
        { name: 'docs', isDirectory: true },
      ],
    };
    expect(await listTree(fs, '/r')).toEqual([
      { name: 'docs', path: '/r/docs', isDir: true },
      { name: 'src', path: '/r/src', isDir: true },
      { name: 'a.ts', path: '/r/a.ts', isDir: false },
      { name: 'b.ts', path: '/r/b.ts', isDir: false },
    ]);
  });
});
