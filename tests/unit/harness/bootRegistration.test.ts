import { describe, expect, it, vi } from 'vitest';

const { NativeUnavailableError } = vi.hoisted(() => ({
  NativeUnavailableError: class extends Error {
    constructor(channel: string) {
      super(`[UglyNative] channel "${channel}" requires a native shell`);
      this.name = 'NativeUnavailableError';
    }
  },
}));

vi.mock('ugly-app/native', () => ({
  native: {},
  NativeUnavailableError,
  taskEntryUrl: (name: string, buildId: string, origin?: string) =>
    `${origin ?? ''}/${buildId}/tasks/${name}.js`,
}));

import {
  MIN_STUDIO_FOR_ALWAYS_ON,
  NOT_KEPT,
  OLD_STUDIO,
  createSelfUpdater,
  maybeSelfUpdate,
  newerBuild,
  syncBoot,
  type BootNative,
} from '../../../client/harness/remote/bootRegistration';

function fake(
  o: { boot?: boolean; setBoot?: () => Promise<{ boot: boolean }> } = {},
) {
  const n = {
    setBoot: vi.fn(
      o.setBoot ?? ((_id: string, boot: boolean) => Promise.resolve({ boot })),
    ),
    isBoot: vi.fn((_id: string) => Promise.resolve(o.boot ?? true)),
    updateBoot: vi.fn((_id: string, _entry: string) =>
      Promise.resolve({ ok: true }),
    ),
  } satisfies BootNative;
  return n;
}

const ORIGIN = 'https://code.ugly.bot';

describe('syncBoot', () => {
  it('passes the wish through to the index task registration', async () => {
    const n = fake();
    expect(await syncBoot(n, true)).toEqual({ boot: true });
    expect(n.setBoot).toHaveBeenCalledWith('harness-index', true);
    expect(await syncBoot(n, false)).toStrictEqual({ boot: false });
    expect(n.setBoot).toHaveBeenLastCalledWith('harness-index', false);
  });

  it('an older Studio (unknown channel) says which Studio is needed', async () => {
    expect(MIN_STUDIO_FOR_ALWAYS_ON).toBe('0.1.233');
    expect(OLD_STUDIO).toBe('Needs Ugly Studio 0.1.233 or later.');
    for (const err of [
      new NativeUnavailableError('task.setBoot'),
      new Error('NativeUnavailable: unknown channel task.setBoot'),
      new Error('unknown channel task.setBoot'),
    ]) {
      const n = fake({ setBoot: () => Promise.reject(err) });
      expect(await syncBoot(n, true)).toEqual({
        boot: false,
        error: OLD_STUDIO,
      });
    }
  });

  it('Studio answering "not a boot task" to a yes is an error, not always on', async () => {
    const n = fake({ setBoot: () => Promise.resolve({ boot: false }) });
    expect(NOT_KEPT).toBe(
      'Ugly Studio did not keep phone access running at login.',
    );
    expect(await syncBoot(n, true)).toStrictEqual({
      boot: false,
      error: NOT_KEPT,
    });
    // Forgetting it is exactly that answer.
    expect(await syncBoot(n, false)).toStrictEqual({ boot: false });
  });

  it('any other failure is reported, not thrown', async () => {
    const n = fake({ setBoot: () => Promise.reject(new Error('disk full')) });
    expect(await syncBoot(n, true)).toEqual({
      boot: false,
      error: 'disk full',
    });
  });
});

describe('newerBuild', () => {
  it('only a strictly newer numeric build counts', () => {
    expect(newerBuild('1797746418264', '1797746418265')).toBe(true);
    expect(newerBuild('1797746418264', '1797746418264')).toBe(false);
    expect(newerBuild('1797746418265', '1797746418264')).toBe(false);
    expect(newerBuild('1797746418264', 'latest')).toBe(false);
    expect(newerBuild('1797746418264', '../1797746418265')).toBe(false);
    expect(newerBuild('dev', '1797746418265')).toBe(false);
    expect(newerBuild('1797746418264', '123')).toBe(false);
    // Longer numbers are larger, not compared as text.
    expect(newerBuild('9999999999', '10000000000')).toBe(true);
  });
});

describe('maybeSelfUpdate', () => {
  const base = { origin: ORIGIN, current: '1797746418264' };

  it('moves the boot task to the newer bundle when no phone is watching', async () => {
    const n = fake();
    expect(
      await maybeSelfUpdate({
        ...base,
        n,
        server: '1797746418265',
        watching: 0,
      }),
    ).toBe('updated');
    expect(n.updateBoot).toHaveBeenCalledWith(
      'harness-index',
      `${ORIGIN}/1797746418265/tasks/harness-index.js`,
    );
  });

  it('never restarts while a phone is watching', async () => {
    const n = fake();
    expect(
      await maybeSelfUpdate({
        ...base,
        n,
        server: '1797746418265',
        watching: 1,
      }),
    ).toBe('skipped');
    expect(n.updateBoot).not.toHaveBeenCalled();
  });

  it('skips an unknown, equal, older or malformed server build', async () => {
    for (const server of [undefined, base.current, '1797746418263', 'x']) {
      const n = fake();
      expect(await maybeSelfUpdate({ ...base, n, server, watching: 0 })).toBe(
        'skipped',
      );
      expect(n.updateBoot).not.toHaveBeenCalled();
    }
  });

  it('skips when the task is not a boot task', async () => {
    const n = fake({ boot: false });
    expect(
      await maybeSelfUpdate({
        ...base,
        n,
        server: '1797746418265',
        watching: 0,
      }),
    ).toBe('skipped');
    expect(n.updateBoot).not.toHaveBeenCalled();
  });

  it('a failed or refused update is skipped, not thrown', async () => {
    const refused = fake();
    refused.updateBoot.mockResolvedValueOnce({ ok: false });
    expect(
      await maybeSelfUpdate({
        ...base,
        n: refused,
        server: '1797746418265',
        watching: 0,
      }),
    ).toBe('skipped');
    const failed = fake();
    failed.updateBoot.mockRejectedValueOnce(new Error('download failed'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(
      await maybeSelfUpdate({
        ...base,
        n: failed,
        server: '1797746418265',
        watching: 0,
      }),
    ).toBe('skipped');
    warn.mockRestore();
  });
});

describe('createSelfUpdater (the link checks every whoami)', () => {
  it('tries each newer build at most once per process', async () => {
    const n = fake();
    n.updateBoot.mockResolvedValue({ ok: false });
    const u = createSelfUpdater({
      n,
      origin: ORIGIN,
      current: '1797746418264',
    });
    expect(await u.check('1797746418265', 0)).toBe('skipped');
    expect(await u.check('1797746418265', 0)).toBe('skipped');
    expect(n.updateBoot).toHaveBeenCalledTimes(1);
    // An equal build is never an update, however often it is seen.
    const same = fake();
    const v = createSelfUpdater({
      n: same,
      origin: ORIGIN,
      current: '1797746418264',
    });
    await v.check('1797746418264', 0);
    await v.check('1797746418264', 0);
    expect(same.updateBoot).not.toHaveBeenCalled();
    // The next deploy gets its own attempt.
    await u.check('1797746418266', 0);
    expect(n.updateBoot).toHaveBeenCalledTimes(2);
  });

  it('a watching phone defers the attempt instead of using it up', async () => {
    const n = fake();
    const u = createSelfUpdater({
      n,
      origin: ORIGIN,
      current: '1797746418264',
    });
    expect(await u.check('1797746418265', 2)).toBe('skipped');
    expect(n.updateBoot).not.toHaveBeenCalled();
    expect(await u.check('1797746418265', 0)).toBe('updated');
    expect(n.updateBoot).toHaveBeenCalledTimes(1);
  });

  it('reset allows one more attempt (always on was just turned on)', async () => {
    const n = fake({ boot: false });
    const u = createSelfUpdater({
      n,
      origin: ORIGIN,
      current: '1797746418264',
    });
    expect(await u.check('1797746418265', 0)).toBe('skipped');
    n.isBoot.mockResolvedValue(true);
    expect(await u.check('1797746418265', 0)).toBe('skipped');
    u.reset();
    expect(await u.check('1797746418265', 0)).toBe('updated');
  });
});
