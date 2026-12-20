// Keep the computer link running at login: the harness-index task registers itself
// as a Studio boot task when the user says yes (Studio then starts it at every
// launch, with launch at login and its tray), and moves itself to a newer bundle
// after a deploy. Studio accepts an update only for a strictly newer numeric build
// folder on the same origin and file; anything else is a no-op, never a restart.
import { NativeUnavailableError, native, taskEntryUrl } from 'ugly-app/native';
import { z } from 'zod';

/** The index task's id (the same as `INDEX_TASK_ID` in indexClient). */
export const BOOT_TASK_ID = 'harness-index';

export const MIN_STUDIO_FOR_ALWAYS_ON = '0.1.233';
export const OLD_STUDIO = `Needs Ugly Studio ${MIN_STUDIO_FOR_ALWAYS_ON} or later.`;
/** Studio answered a yes with "not a boot task". */
export const NOT_KEPT =
  'Ugly Studio did not keep phone access running at login.';

export interface BootNative {
  setBoot(id: string, boot: boolean): Promise<{ boot: boolean }>;
  isBoot(id: string): Promise<boolean>;
  updateBoot(id: string, entry: string): Promise<{ ok: boolean }>;
}

const SetBootReplySchema = z.object({ boot: z.boolean() });
const UpdateBootReplySchema = z.object({ ok: z.boolean() });

/** The real host calls, every reply safeParsed. */
export function nativeBoot(): BootNative {
  return {
    async setBoot(id, boot) {
      const r = SetBootReplySchema.safeParse(
        await native.task.setBoot(id, boot),
      );
      if (!r.success) throw new Error('malformed task.setBoot reply');
      return r.data;
    },
    async isBoot(id) {
      return (await native.task.enum()).some(
        (t) => t.id === id && t.boot === true,
      );
    },
    async updateBoot(id, entry) {
      const r = UpdateBootReplySchema.safeParse(
        await native.task.updateBoot(id, entry),
      );
      if (!r.success) throw new Error('malformed task.updateBoot reply');
      return r.data;
    },
  };
}

function oldStudio(e: unknown): boolean {
  if (e instanceof NativeUnavailableError) return true;
  const m = e instanceof Error ? e.message : String(e);
  return /NativeUnavailable|unknown channel|requires a native shell/i.test(m);
}

/**
 * Register (or forget) the index task as a boot task. Never throws. `boot` is
 * what Studio says it now is; a yes it declined comes back with an error.
 */
export async function syncBoot(
  n: BootNative,
  want: boolean,
): Promise<{ boot: boolean; error?: string }> {
  try {
    const r = await n.setBoot(BOOT_TASK_ID, want);
    if (want && !r.boot) return { boot: false, error: NOT_KEPT };
    return { boot: r.boot };
  } catch (e) {
    if (oldStudio(e)) return { boot: false, error: OLD_STUDIO };
    return { boot: false, error: e instanceof Error ? e.message : String(e) };
  }
}

const BUILD_RE = /^\d{10,}$/;

/** Both are build folders (10+ digits) and the server's is strictly newer. */
export function newerBuild(current: string, server: string): boolean {
  if (!BUILD_RE.test(current) || !BUILD_RE.test(server)) return false;
  return BigInt(server) > BigInt(current);
}

/**
 * Move the boot task to the server's newer bundle, only while no phone is
 * watching. A refused or failed update keeps the running bundle.
 */
export async function maybeSelfUpdate(o: {
  n: BootNative;
  origin: string;
  current: string;
  server: string | undefined;
  watching: number;
}): Promise<'updated' | 'skipped'> {
  if (o.watching > 0) return 'skipped';
  if (o.server === undefined || !newerBuild(o.current, o.server))
    return 'skipped';
  try {
    if (!(await o.n.isBoot(BOOT_TASK_ID))) return 'skipped';
    const r = await o.n.updateBoot(
      BOOT_TASK_ID,
      taskEntryUrl(BOOT_TASK_ID, o.server, o.origin),
    );
    return r.ok ? 'updated' : 'skipped';
  } catch (e) {
    console.warn('remote: moving to the newer bundle failed', e);
    return 'skipped';
  }
}

/**
 * The link's self-update: at most one attempt per server build per process (a
 * refused or failed move is not retried until the next build). A watching phone
 * does not use up the attempt; it is made at the next check with no phone.
 */
export function createSelfUpdater(o: {
  n: BootNative;
  origin: string;
  current: string;
}): {
  check(
    server: string | undefined,
    watching: number,
  ): Promise<'updated' | 'skipped'>;
  /** The always-on answer changed: allow one more attempt. */
  reset(): void;
} {
  let tried: string | undefined;
  return {
    async check(server, watching) {
      if (server === undefined || server === tried || watching > 0)
        return 'skipped';
      tried = server;
      return maybeSelfUpdate({ ...o, server, watching });
    },
    reset() {
      tried = undefined;
    },
  };
}
