// Studio selects the bundle at startup. Phone registration never upgrades
// or restarts a running task in response to a server deployment.
import { NativeUnavailableError, native } from 'ugly-app/native';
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
}

const SetBootReplySchema = z.object({ boot: z.boolean() });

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
