import { describe, expect, it, vi } from 'vitest';
import {
  checkAccount,
  createRemoteSettings,
  phoneAccessSettings,
  wantsBoot,
} from '../../../client/harness/remote/remoteSettings';
import type { ComputerFs } from '../../../client/harness/remote/computerIdentity';

vi.mock('ugly-app/native', () => ({ native: {} }));

function memFs(
  initial: Record<string, string> = {},
): ComputerFs & { files: Record<string, string> } {
  const files = { ...initial };
  return {
    files,
    readFile: (p) =>
      p in files
        ? Promise.resolve(files[p])
        : Promise.reject(new Error('ENOENT')),
    writeFile: (p, d) => {
      files[p] = d;
      return Promise.resolve();
    },
    rename: (a, b) => {
      files[b] = files[a];
      delete files[a];
      return Promise.resolve();
    },
    mkdir: () => Promise.resolve(),
  };
}

const FILE = '/home/u/.ugly-code/remote.json';

describe('remote settings', () => {
  it('phone access is on when never set, and the switch is saved', async () => {
    const fs = memFs();
    const s = await createRemoteSettings(fs, '/home/u');
    expect(s.get()).toEqual({ v: 1, enabled: true });
    await s.update((x) => ({ ...x, enabled: true, owner: 'alice' }));
    const again = await createRemoteSettings(fs, '/home/u');
    expect(again.get()).toEqual({ v: 1, enabled: true, owner: 'alice' });
    expect(JSON.parse(fs.files[FILE] ?? '')).toMatchObject({ enabled: true });
  });

  it('an explicit off stays off', async () => {
    const fs = memFs({ [FILE]: JSON.stringify({ v: 1, enabled: false }) });
    const s = await createRemoteSettings(fs, '/home/u');
    expect(s.get()).toEqual({ v: 1, enabled: false });
  });

  it('an unreadable settings file keeps phone access off', async () => {
    const fs = memFs({ [FILE]: JSON.stringify({ v: 2, enabled: 'yes' }) });
    const s = await createRemoteSettings(fs, '/home/u');
    expect(s.get().enabled).toBe(false);
    const bad = memFs({ [FILE]: '{not json' });
    const s2 = await createRemoteSettings(bad, '/home/u');
    expect(s2.get().enabled).toBe(false);
  });

  it('a file from a build with per-phone pairing still parses, switch unchanged', async () => {
    const old = (enabled: boolean): string =>
      JSON.stringify({
        v: 1,
        enabled,
        owner: 'alice',
        phones: [
          { id: 'dev-1111-aaaa', label: 'Safari on iPhone', addedAt: 1 },
        ],
      });
    for (const enabled of [false, true]) {
      const fs = memFs({ [FILE]: old(enabled) });
      const s = await createRemoteSettings(fs, '/home/u');
      expect(s.get()).toEqual({ v: 1, enabled, owner: 'alice' });
      // The next write drops the old allow-list.
      await s.update((x) => ({ ...x }));
      expect(JSON.parse(fs.files[FILE] ?? '')).toEqual({
        v: 1,
        enabled,
        owner: 'alice',
      });
    }
  });

  it('a file from before the always-on question parses; the answer is saved', async () => {
    const fs = memFs({
      [FILE]: JSON.stringify({ v: 1, enabled: true, owner: 'alice' }),
    });
    const s = await createRemoteSettings(fs, '/home/u');
    expect(s.get()).toEqual({ v: 1, enabled: true, owner: 'alice' });
    expect(s.get().alwaysOn).toBeUndefined();
    expect(s.get().askedAlwaysOn).toBeUndefined();
    await s.update((x) => ({ ...x, alwaysOn: false, askedAlwaysOn: true }));
    expect(JSON.parse(fs.files[FILE] ?? '')).toEqual({
      v: 1,
      enabled: true,
      owner: 'alice',
      alwaysOn: false,
      askedAlwaysOn: true,
    });
    const again = await createRemoteSettings(fs, '/home/u');
    expect(again.get().askedAlwaysOn).toBe(true);
    expect(again.get().alwaysOn).toBe(false);
  });

  it('a corrupt file reads as off', async () => {
    const fs = memFs({ [FILE]: '{"v":1,"enabled":"yes"' });
    expect((await createRemoteSettings(fs, '/home/u')).get().enabled).toBe(
      false,
    );
  });
});

describe('account check (the link verifies its sign-in)', () => {
  async function setup(owner?: string) {
    const fs = memFs();
    const settings = await createRemoteSettings(fs, '/home/u');
    await settings.update((s) => ({
      ...s,
      enabled: true,
      ...(owner !== undefined ? { owner } : {}),
    }));
    const renew = vi.fn(async () => undefined);
    return { settings, renew };
  }

  it('adopts the first account it sees as the owner', async () => {
    const h = await setup();
    expect(
      await checkAccount({
        whoami: async () => 'alice',
        settings: h.settings,
        claim: false,
        renew: h.renew,
      }),
    ).toEqual({ ok: true, userId: 'alice' });
    expect(h.settings.get().owner).toBe('alice');
  });

  it('stops for a different account unless the user just switched phone access on', async () => {
    const h = await setup('alice');
    const r = await checkAccount({
      whoami: async () => 'bob',
      settings: h.settings,
      claim: false,
      renew: h.renew,
    });
    expect(r).toMatchObject({ ok: false, signedOut: false });
    expect(h.settings.get().owner).toBe('alice');
    expect(h.renew).not.toHaveBeenCalled();
    // Switching it on links the computer to the signed-in account with a new id.
    expect(
      await checkAccount({
        whoami: async () => 'bob',
        settings: h.settings,
        claim: true,
        renew: h.renew,
      }),
    ).toEqual({ ok: true, userId: 'bob' });
    expect(h.settings.get().owner).toBe('bob');
    expect(h.renew).toHaveBeenCalledTimes(1);
  });

  it('a rejected token means signed out; a network error means try again', async () => {
    const h = await setup('alice');
    expect(
      await checkAccount({
        whoami: () => Promise.reject(new Error('Unauthorized')),
        settings: h.settings,
        claim: false,
        renew: h.renew,
      }),
    ).toMatchObject({ ok: false, signedOut: true });
    expect(
      await checkAccount({
        whoami: () => Promise.reject(new Error('fetch failed')),
        settings: h.settings,
        claim: false,
        renew: h.renew,
      }),
    ).toEqual({ ok: 'retry' });
  });
});

describe('the phone access switch and the always-on answer', () => {
  const off = { v: 1 as const, enabled: false };

  it('the answer is saved and marks the question asked, yes or no', () => {
    const yes = phoneAccessSettings(off, true, true);
    expect(yes).toEqual({
      v: 1,
      enabled: true,
      alwaysOn: true,
      askedAlwaysOn: true,
    });
    expect(wantsBoot(yes)).toBe(true);
    const no = phoneAccessSettings(off, true, false);
    expect(no).toEqual({
      v: 1,
      enabled: true,
      alwaysOn: false,
      askedAlwaysOn: true,
    });
    expect(wantsBoot(no)).toBe(false);
  });

  it('off keeps the saved yes; on again without an answer gets the boot task back', () => {
    const yes = phoneAccessSettings(off, true, true);
    const turnedOff = phoneAccessSettings(yes, false);
    expect(turnedOff.alwaysOn).toBe(true);
    expect(turnedOff.askedAlwaysOn).toBe(true);
    expect(wantsBoot(turnedOff)).toBe(false); // off forgets the boot task
    const onAgain = phoneAccessSettings(turnedOff, true);
    expect(onAgain).toEqual({
      v: 1,
      enabled: true,
      alwaysOn: true,
      askedAlwaysOn: true,
    });
    expect(wantsBoot(onAgain)).toBe(true);
  });

  it('on without ever answering leaves the question unasked and no boot task', () => {
    const on = phoneAccessSettings(off, true);
    expect(on).toEqual({ v: 1, enabled: true });
    expect(wantsBoot(on)).toBe(false);
  });
});
