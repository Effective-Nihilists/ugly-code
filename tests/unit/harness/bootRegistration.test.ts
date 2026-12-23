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
  } satisfies BootNative;
  return n;
}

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
