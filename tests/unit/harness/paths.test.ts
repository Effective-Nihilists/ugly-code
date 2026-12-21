// Containment is a safety check (what may be read and written), so the refusals matter
// more than the matches. On POSIX a backslash is an ordinary character of a file name.
import { describe, expect, it, vi } from 'vitest';
import { resolveInside } from '../../../client/harness/native/containment';
import { opensReadOnly } from '../../../client/harness/lsp/catalog';
import { isInside, samePath } from '../../../shared/harness/paths';

const INSIDE: [string, string][] = [
  ['/s/a.ts', '/s'],
  ['/s', '/s'],
  ['/s/a/../b.ts', '/s/'],
  // One odd file name in /s, not a way out of it.
  ['/s/a\\..\\..\\x', '/s'],
  ['C:\\repo\\a.ts', 'C:\\repo'],
  ['C:\\repo', 'C:\\repo\\'],
  ['c:\\repo\\src\\a.ts', 'C:\\repo'],
  ['C:/repo/src/a.ts', 'C:\\repo'],
  ['C:\\repo/src\\a.ts', 'c:/repo/'],
  ['C:\\repo\\src\\..\\a.ts', 'C:\\repo'],
  ['C:\\a.ts', 'C:\\'],
  ['\\\\srv\\share\\repo\\a.ts', '\\\\srv\\share\\repo'],
  ['//srv/share/repo/a.ts', '\\\\srv\\share\\repo'],
];
const OUTSIDE: [string, string][] = [
  ['/s2/a.ts', '/s'],
  ['/s/../x', '/s'],
  ['/s\\..\\x', '/s'],
  ['/s\\a.ts', '/s'],
  ['C:\\s\\a.ts', '/s'],
  ['C:\\repo\\..\\x', 'C:\\repo'],
  ['C:\\repo/../x', 'C:\\repo'],
  ['C:\\repo\\a\\..\\..\\x', 'C:\\repo'],
  ['C:\\repo2', 'C:\\repo'],
  ['C:\\repo2\\a.ts', 'C:\\repo'],
  ['D:\\repo\\a.ts', 'C:\\repo'],
  // Windows drops trailing dots and spaces of a name: this one is `..`.
  ['C:\\repo\\.. \\x', 'C:\\repo'],
  ['C:\\x\\...\\repo\\a.ts', 'C:\\repo'],
  // Relative to the current folder of drive C.
  ['C:repo\\a.ts', 'C:\\repo'],
  ['repo\\a.ts', 'C:\\repo'],
  ['/repo/a.ts', 'C:\\repo'],
  ['\\\\srv\\share\\repo\\a.ts', 'C:\\repo'],
  ['\\\\?\\C:\\repo\\a.ts', 'C:\\repo'],
  ['\\\\srv\\share\\repo\\..\\x', '\\\\srv\\share\\repo'],
  ['\\\\srv\\share2\\repo\\a.ts', '\\\\srv\\share\\repo'],
  ['\\\\other\\share\\repo\\a.ts', '\\\\srv\\share\\repo'],
  // `..` never climbs out of a share.
  ['\\\\srv\\share\\..\\..\\other\\share\\a', '\\\\other\\share'],
];

describe('isInside', () => {
  it.each(INSIDE)('%s is in %s', (path, cwd) => {
    expect(isInside(path, cwd)).toBe(true);
  });
  it.each(OUTSIDE)('%s is not in %s', (path, cwd) => {
    expect(isInside(path, cwd)).toBe(false);
  });
});

describe('resolveInside', () => {
  const same = (p: string): Promise<string> => Promise.resolve(p);
  it.each(INSIDE)('%s resolves in %s', async (path, cwd) => {
    expect(await resolveInside(path, cwd, same)).toBe(path);
  });
  it.each(OUTSIDE)('%s never reaches the disk for %s', async (path, cwd) => {
    const rp = vi.fn(same);
    expect(await resolveInside(path, cwd, rp)).toBeNull();
    expect(rp).not.toHaveBeenCalled();
  });
  it('refuses a Windows link that leads out', async () => {
    const rp = (p: string): Promise<string> =>
      Promise.resolve(p.includes('link') ? 'C:\\secret\\a.ts' : p);
    expect(
      await resolveInside('C:\\repo\\link\\a.ts', 'C:\\repo', rp),
    ).toBeNull();
  });
});

it('samePath: separators and the drive letter do not matter, on Windows only', () => {
  expect(samePath('c:/repo/a.ts', 'C:\\repo\\a.ts')).toBe(true);
  expect(samePath('C:\\repo\\a.ts', 'C:\\repo\\b.ts')).toBe(false);
  expect(samePath('/s/a.ts', '/s/a.ts')).toBe(true);
  expect(samePath('/s/a\\b.ts', '/s/a/b.ts')).toBe(false);
  expect(samePath('/S/a.ts', '/s/a.ts')).toBe(false);
});

it('a jump target opens read-only outside the folder or in node_modules', () => {
  expect(opensReadOnly('c:\\repo\\a.ts', 'C:/repo')).toBe(false);
  expect(opensReadOnly('C:\\repo2\\a.ts', 'C:\\repo')).toBe(true);
  expect(opensReadOnly('C:\\repo\\node_modules\\x\\a.ts', 'C:\\repo')).toBe(
    true,
  );
  expect(opensReadOnly('/o\\..\\s/a.ts', '/s')).toBe(true);
});
