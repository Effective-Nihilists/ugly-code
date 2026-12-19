import { describe, expect, it, vi } from 'vitest';
import {
  checkAccount,
  createPairing,
  createRemoteSettings,
  PAIR_REQUEST_MS,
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
const PHONE = { id: 'dev-1111-aaaa', label: 'Safari on iPhone' };
const OTHER = { id: 'dev-2222-bbbb', label: 'Chrome on Android' };

describe('remote settings', () => {
  it('phone access is off until switched on, and the switch is saved', async () => {
    const fs = memFs();
    const s = await createRemoteSettings(fs, '/home/u');
    expect(s.get()).toEqual({ v: 1, enabled: false, phones: [] });
    await s.update((x) => ({ ...x, enabled: true, owner: 'alice' }));
    const again = await createRemoteSettings(fs, '/home/u');
    expect(again.get()).toEqual({
      v: 1,
      enabled: true,
      owner: 'alice',
      phones: [],
    });
    expect(JSON.parse(fs.files[FILE] ?? '')).toMatchObject({ enabled: true });
  });

  it('a corrupt file reads as off', async () => {
    const fs = memFs({ [FILE]: '{"v":1,"enabled":"yes"' });
    expect((await createRemoteSettings(fs, '/home/u')).get().enabled).toBe(
      false,
    );
  });
});

describe('pairing', () => {
  async function setup() {
    const fs = memFs();
    const settings = await createRemoteSettings(fs, '/home/u');
    let now = 1_000_000;
    const p = createPairing(settings, () => now);
    return {
      p,
      settings,
      fs,
      advance: (ms: number) => (now += ms),
      now: () => now,
    };
  }

  it('an unknown phone is asked about once, then waits; allowing it saves it', async () => {
    const h = await setup();
    expect(h.p.check(PHONE, h.now())).toBe('new');
    expect(h.p.check(PHONE, h.now())).toBe('waiting');
    expect(h.p.requests(h.now())).toEqual([{ ...PHONE, at: 1_000_000 }]);
    await h.p.decide(PHONE.id, true);
    expect(h.p.check(PHONE, h.now())).toBe('allowed');
    expect(h.p.requests(h.now())).toEqual([]);
    expect(h.settings.get().phones).toEqual([{ ...PHONE, addedAt: 1_000_000 }]);
  });

  it('a denied phone stays refused without asking again for an hour', async () => {
    const h = await setup();
    h.p.check(OTHER, h.now());
    await h.p.decide(OTHER.id, false);
    expect(h.p.check(OTHER, h.now())).toBe('denied');
    expect(h.p.requests(h.now())).toEqual([]);
    h.advance(3600_000 + 1);
    expect(h.p.check(OTHER, h.now())).toBe('new');
  });

  it('an unanswered request expires and asks again', async () => {
    const h = await setup();
    h.p.check(PHONE, h.now());
    h.advance(PAIR_REQUEST_MS + 1);
    expect(h.p.requests(h.now())).toEqual([]);
    expect(h.p.check(PHONE, h.now())).toBe('new');
  });

  it('only a waiting request can be allowed (no allowing made-up ids)', async () => {
    const h = await setup();
    await expect(h.p.decide('dev-9999-zzzz', true)).rejects.toThrow(
      /no request/i,
    );
    expect(h.settings.get().phones).toEqual([]);
  });

  it('removing a phone refuses it again', async () => {
    const h = await setup();
    h.p.check(PHONE, h.now());
    await h.p.decide(PHONE.id, true);
    await h.p.remove(PHONE.id);
    expect(h.settings.get().phones).toEqual([]);
    expect(h.p.check(PHONE, h.now())).toBe('new');
  });

  it('keeps at most 10 waiting requests', async () => {
    const h = await setup();
    for (let i = 0; i < 15; i++) {
      h.advance(1);
      h.p.check(
        { id: `dev-${String(i).padStart(4, '0')}-xxxx`, label: 'x' },
        h.now(),
      );
    }
    const r = h.p.requests(h.now());
    expect(r).toHaveLength(10);
    expect(r[0]?.id).toBe('dev-0014-xxxx');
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
    const clearPhones = vi.fn(async () => undefined);
    return { settings, renew, clearPhones };
  }

  it('adopts the first account it sees as the owner', async () => {
    const h = await setup();
    expect(
      await checkAccount({
        whoami: async () => 'alice',
        settings: h.settings,
        claim: false,
        renew: h.renew,
        clearPhones: h.clearPhones,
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
      clearPhones: h.clearPhones,
    });
    expect(r).toMatchObject({ ok: false, signedOut: false });
    expect(h.settings.get().owner).toBe('alice');
    expect(h.renew).not.toHaveBeenCalled();
    // Switching it on links the computer to the signed-in account: new id, no phones.
    expect(
      await checkAccount({
        whoami: async () => 'bob',
        settings: h.settings,
        claim: true,
        renew: h.renew,
        clearPhones: h.clearPhones,
      }),
    ).toEqual({ ok: true, userId: 'bob' });
    expect(h.settings.get().owner).toBe('bob');
    expect(h.renew).toHaveBeenCalledTimes(1);
    expect(h.clearPhones).toHaveBeenCalledTimes(1);
  });

  it('a rejected token means signed out; a network error means try again', async () => {
    const h = await setup('alice');
    expect(
      await checkAccount({
        whoami: () => Promise.reject(new Error('Unauthorized')),
        settings: h.settings,
        claim: false,
        renew: h.renew,
        clearPhones: h.clearPhones,
      }),
    ).toMatchObject({ ok: false, signedOut: true });
    expect(
      await checkAccount({
        whoami: () => Promise.reject(new Error('fetch failed')),
        settings: h.settings,
        claim: false,
        renew: h.renew,
        clearPhones: h.clearPhones,
      }),
    ).toEqual({ ok: 'retry' });
  });
});
