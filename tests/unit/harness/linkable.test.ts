import { describe, expect, it, vi } from 'vitest';
import { confirmedMatches } from '../../../client/harness/assets/linkable';
import { createLimiter } from '../../../client/harness/native/limiter';

describe('confirmedMatches (what LinkedText stats)', () => {
  it('never stats /etc/passwd, ../x.ts or ~/.ssh/id_rsa', async () => {
    const exists = vi.fn().mockResolvedValue(true);
    const r = await confirmedMatches(
      'read /etc/passwd, ../x.ts and ~/.ssh/id_rsa',
      '/w/repo',
      exists,
    );
    expect(r).toEqual([]);
    expect(exists).not.toHaveBeenCalled();
  });

  it('stats and returns paths inside cwd only', async () => {
    const exists = vi
      .fn()
      .mockImplementation((p: string) =>
        Promise.resolve(p !== '/w/repo/gone.ts'),
      );
    const r = await confirmedMatches(
      'see src/a.ts, gone.ts and /etc/hosts.txt',
      '/w/repo',
      exists,
    );
    expect(r.map((m) => m.abs)).toEqual(['/w/repo/src/a.ts']);
    expect(exists.mock.calls.map((c) => c[0])).toEqual([
      '/w/repo/src/a.ts',
      '/w/repo/gone.ts',
    ]);
  });

  it('does not escape cwd through a traversal inside the path', async () => {
    const exists = vi.fn().mockResolvedValue(true);
    expect(await confirmedMatches('src/../../x.ts', '/w/repo', exists)).toEqual(
      [],
    );
    expect(exists).not.toHaveBeenCalled();
  });
});

describe('fileExists negative cache', () => {
  it('caches hits, and forgets misses after expireMissing', async () => {
    vi.resetModules();
    const stat = vi
      .fn()
      .mockImplementation((p: string) =>
        p === '/a'
          ? Promise.resolve({ isFile: true })
          : Promise.reject(new Error('ENOENT')),
      );
    const exists = vi.fn(async (path: string) => path === '/a');
    vi.doMock('ugly-app/native', () => ({
      native: { fs: { exists, stat } },
      isNativeAvailable: () => true,
    }));
    const m = await import('../../../client/harness/native/fileExists');
    expect(await m.fileExists('/a')).toBe(true);
    expect(await m.fileExists('/a')).toBe(true);
    expect(await m.fileExists('/b')).toBe(false);
    expect(await m.fileExists('/b')).toBe(false);
    expect(exists).toHaveBeenCalledTimes(2);
    expect(stat).toHaveBeenCalledTimes(1);
    m.expireMissing();
    await m.fileExists('/b');
    await m.fileExists('/a');
    expect(exists).toHaveBeenCalledTimes(3);
    expect(stat).toHaveBeenCalledTimes(1);
    vi.doUnmock('ugly-app/native');
  });

  it('says no without asking when there is no native bridge (the phone)', async () => {
    vi.resetModules();
    const stat = vi.fn();
    vi.doMock('ugly-app/native', () => ({
      native: { fs: { stat } },
      isNativeAvailable: () => false,
    }));
    const m = await import('../../../client/harness/native/fileExists');
    expect(await m.fileExists('/a')).toBe(false);
    expect(stat).not.toHaveBeenCalled();
    vi.doUnmock('ugly-app/native');
  });
});

describe('createLimiter', () => {
  it('runs at most n jobs at once', async () => {
    const limit = createLimiter(2);
    let active = 0;
    let peak = 0;
    const job = async (): Promise<void> => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
    };
    await Promise.all(Array.from({ length: 6 }, () => limit(job)));
    expect(peak).toBe(2);
  });
});
