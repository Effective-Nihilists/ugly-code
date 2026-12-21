// Phone access settings on this desktop: ~/.ugly-code/remote.json
// { v: 1, enabled, owner?, alwaysOn?, askedAlwaysOn? }. Phone access is ON when the
// user never set it (no file); an explicit off, or a file we cannot read, is off.
// `owner` is the ugly.bot account the computer link was linked to. While it is on,
// anyone signed in to that account can use this computer's sessions from a
// browser: there is no per-phone pairing (stronger protection would need real
// cryptographic pairing).
import { z } from 'zod';
import type { ComputerFs } from './computerIdentity';

// zod objects drop unknown keys, so a file written by an older build (with the
// removed `phones` allow-list) still parses and keeps its `enabled` as it was.
const SettingsSchema = z.object({
  v: z.literal(1),
  enabled: z.boolean(),
  owner: z.string().min(1).max(200).optional(),
  /** Keep the link running at login (the index task is a Studio boot task). */
  alwaysOn: z.boolean().optional(),
  /** The user answered the always-on question once; do not ask again. */
  askedAlwaysOn: z.boolean().optional(),
});
export type RemoteSettingsData = z.infer<typeof SettingsSchema>;

const OFF: RemoteSettingsData = { v: 1, enabled: false };
/** Never set: phone access is on by default. */
const DEFAULT: RemoteSettingsData = { v: 1, enabled: true };

export interface RemoteSettings {
  get(): RemoteSettingsData;
  update(
    fn: (s: RemoteSettingsData) => RemoteSettingsData,
  ): Promise<RemoteSettingsData>;
}

/**
 * The switch flipped. `alwaysOn` is the user's answer to "keep it running at
 * login" (saved, and the question marked asked); without one the saved answer
 * stays, also when phone access goes off, so switching it on again needs no
 * new question.
 */
export function phoneAccessSettings(
  x: RemoteSettingsData,
  on: boolean,
  alwaysOn?: boolean,
): RemoteSettingsData {
  return {
    ...x,
    enabled: on,
    ...(alwaysOn !== undefined ? { alwaysOn, askedAlwaysOn: true } : {}),
  };
}

/** The index task should be a Studio boot task (off always forgets it). */
export function wantsBoot(s: RemoteSettingsData): boolean {
  return s.enabled && s.alwaysOn === true;
}

export function remoteSettingsFile(home: string): string {
  return `${home}/.ugly-code/remote.json`;
}

export async function createRemoteSettings(
  fs: ComputerFs,
  home: string,
): Promise<RemoteSettings> {
  let current = DEFAULT;
  let text: string | null = null;
  try {
    text = await fs.readFile(remoteSettingsFile(home));
  } catch {
    /* no file yet: never set, so the default (on) */
  }
  if (text !== null) {
    let r: ReturnType<typeof SettingsSchema.safeParse> | null = null;
    try {
      r = SettingsSchema.safeParse(JSON.parse(text));
    } catch {
      r = null;
    }
    if (r?.success === true) current = r.data;
    else {
      current = OFF;
      console.error(
        'remote: ~/.ugly-code/remote.json is not valid; phone access stays off',
      );
    }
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
 * signed-in account with a new id.
 */
export async function checkAccount(o: {
  whoami(): Promise<string>;
  settings: RemoteSettings;
  claim: boolean;
  renew(): Promise<void>;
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
  if (owner !== undefined) await o.renew();
  await o.settings.update((s) => ({ ...s, owner: userId }));
  return { ok: true, userId };
}
