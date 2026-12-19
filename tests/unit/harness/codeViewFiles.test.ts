import { mkdtemp, mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveInside } from '../../../client/harness/native/containment';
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
