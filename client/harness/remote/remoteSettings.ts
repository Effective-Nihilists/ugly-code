// Phone access settings on this desktop: ~/.ugly-code/remote.json
// { v: 1, enabled, owner?, phones }. Phone access is OFF until the user switches
// it on. `owner` is the ugly.bot account the computer link was linked to; `phones`
// are the browsers the user allowed. Requests from other phones wait in memory
// for the desktop user to allow or deny them.
import { z } from 'zod';
import { DeviceSchema, type Device } from '../../../shared/harness/remote';
import type { ComputerFs } from './computerIdentity';
import type { PairingGate } from './remoteHost';

const PhoneSchema = DeviceSchema.extend({ addedAt: z.number() });
export type Phone = z.infer<typeof PhoneSchema>;

const SettingsSchema = z.object({
  v: z.literal(1),
  enabled: z.boolean(),
  owner: z.string().min(1).max(200).optional(),
  phones: z.array(PhoneSchema).max(50),
});
export type RemoteSettingsData = z.infer<typeof SettingsSchema>;

const OFF: RemoteSettingsData = { v: 1, enabled: false, phones: [] };

export interface RemoteSettings {
  get(): RemoteSettingsData;
  update(
    fn: (s: RemoteSettingsData) => RemoteSettingsData,
  ): Promise<RemoteSettingsData>;
}

export function remoteSettingsFile(home: string): string {
  return `${home}/.ugly-code/remote.json`;
}

export async function createRemoteSettings(
  fs: ComputerFs,
  home: string,
): Promise<RemoteSettings> {
  let current = OFF;
  try {
    const r = SettingsSchema.safeParse(
      JSON.parse(await fs.readFile(remoteSettingsFile(home))),
    );
    if (r.success) current = r.data;
    else
      console.error(
        'remote: ~/.ugly-code/remote.json is not valid; phone access stays off',
      );
  } catch {
    /* no file yet (or unreadable JSON): off */
  }
  // Writes go one after another so a fast toggle cannot land out of order.
  let chain: Promise<unknown> = Promise.resolve();
  return {
    get: () => current,
    update(fn) {
      const next = SettingsSchema.parse(fn(current));
      current = next;
      const write = chain.then(async () => {
        await fs.mkdir(`${home}/.ugly-code`);
        const tmp = `${remoteSettingsFile(home)}.${Date.now()}.tmp`;
        await fs.writeFile(tmp, JSON.stringify(next, null, 2));
        await fs.rename(tmp, remoteSettingsFile(home));
      });
      chain = write.catch(() => undefined);
      return write.then(() => next);
    },
  };
}

/** A request not answered in this long is dropped (the phone asks again). */
export const PAIR_REQUEST_MS = 10 * 60_000;
/** A denied phone is not asked about again for this long. */
export const DENY_MS = 3600_000;
const MAX_REQUESTS = 10;

export interface PairRequest extends Device {
  at: number;
}

export interface Pairing extends PairingGate {
  /** Phones waiting for an answer, newest first. */
  requests(now: number): PairRequest[];
  /** Allow or deny a waiting phone. */
  decide(deviceId: string, allow: boolean): Promise<void>;
  remove(deviceId: string): Promise<void>;
  phones(): Phone[];
  /** Forget every allowed phone (the computer was linked to another account). */
  clear(): Promise<void>;
}

export function createPairing(
  settings: RemoteSettings,
  now: () => number,
): Pairing {
  const waiting = new Map<string, PairRequest>();
  const denied = new Map<string, number>();

  const prune = (t: number): void => {
    for (const [id, r] of waiting)
      if (t - r.at > PAIR_REQUEST_MS) waiting.delete(id);
    for (const [id, until] of denied) if (until <= t) denied.delete(id);
  };

  return {
    check(device, t) {
      prune(t);
      if (settings.get().phones.some((p) => p.id === device.id))
        return 'allowed';
      if (denied.has(device.id)) return 'denied';
      if (waiting.has(device.id)) return 'waiting';
      waiting.set(device.id, { id: device.id, label: device.label, at: t });
      // Keep the newest few: a flood of made-up phones cannot grow this without bound.
      const keep = new Set(
        [...waiting.values()]
          .sort((a, b) => b.at - a.at)
          .slice(0, MAX_REQUESTS)
          .map((r) => r.id),
      );
      for (const id of waiting.keys()) if (!keep.has(id)) waiting.delete(id);
      return 'new';
    },
    requests(t) {
      prune(t);
      return [...waiting.values()].sort((a, b) => b.at - a.at);
    },
    async decide(deviceId, allow) {
      const r = waiting.get(deviceId);
      if (r === undefined)
        throw new Error('No request from that phone is waiting.');
      waiting.delete(deviceId);
      if (!allow) {
        denied.set(deviceId, now() + DENY_MS);
        return;
      }
      await settings.update((s) => ({
        ...s,
        phones: [
          ...s.phones.filter((p) => p.id !== deviceId),
          { id: r.id, label: r.label, addedAt: now() },
        ].slice(-50),
      }));
    },
    async remove(deviceId) {
      await settings.update((s) => ({
        ...s,
        phones: s.phones.filter((p) => p.id !== deviceId),
      }));
    },
    phones: () => settings.get().phones,
    async clear() {
      waiting.clear();
      denied.clear();
      await settings.update((s) => ({ ...s, phones: [] }));
    },
  };
}

export const OTHER_ACCOUNT =
  'Phone access on this computer is linked to another ugly.bot account. Switch it off and on to link it to this one.';
export const SIGNED_OUT =
  'The sign-in phone access used has ended. Open ugly-code to sign in again.';

export type AccountCheck =
  | { ok: true; userId: string }
  | { ok: false; signedOut: boolean; reason: string }
  | { ok: 'retry' };

/**
 * Who the link's token belongs to, against the account the computer is linked to.
 * The first account seen becomes the owner. Another account is refused, unless the
 * user just switched phone access on (`claim`): then the computer is linked to the
 * signed-in account with a new id and no allowed phones.
 */
export async function checkAccount(o: {
  whoami(): Promise<string>;
  settings: RemoteSettings;
  claim: boolean;
  renew(): Promise<void>;
  clearPhones(): Promise<void>;
}): Promise<AccountCheck> {
  let userId: string;
  try {
    userId = await o.whoami();
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (/unauthorized|requires authentication|signed out/i.test(m))
      return { ok: false, signedOut: true, reason: SIGNED_OUT };
    return { ok: 'retry' };
  }
  const owner = o.settings.get().owner;
  if (owner === userId) return { ok: true, userId };
  if (owner !== undefined && !o.claim)
    return { ok: false, signedOut: false, reason: OTHER_ACCOUNT };
  if (owner !== undefined) {
    await o.renew();
    await o.clearPhones();
  }
  await o.settings.update((s) => ({ ...s, owner: userId }));
  return { ok: true, userId };
}
