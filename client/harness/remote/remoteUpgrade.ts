import type { z } from 'zod';
import type {
  StartPayloadSchema,
  StartReplySchema,
} from '../../../shared/harness/remote';
import { PendingUpgrade, type UpgradeWait } from '../proxy/upgradeWait';

interface Waiting {
  viewer: string;
  sessionId: string;
  expires: number;
  state: UpgradeWait;
  done: boolean;
  error?: Error;
}

// One link owns the wait. The phone may confirm the offer it received, but
// never supplies a task id or an instance id to Studio.
export function remoteStarts(
  run: string,
  now: () => number,
  stopped: () => boolean,
  start: (id: string) => Promise<void>,
) {
  const waits = new Map<string, Waiting>();
  function status(token: string, entry: Waiting) {
    const { force, stopping, unsupported } = entry.state;
    return {
      ok: false as const,
      run,
      token,
      canForce: !!force,
      stopping: !!stopping,
      unsupported: !!unsupported,
    };
  }
  return async (
    viewer: string,
    request: z.infer<typeof StartPayloadSchema>,
    targetRun?: string,
  ): Promise<z.infer<typeof StartReplySchema>> => {
    const { sessionId, upgrade } = request;
    const at = now();
    for (const [key, value] of waits)
      if (value.expires <= at) waits.delete(key);
    if (upgrade) {
      const entry = waits.get(upgrade.token);
      if (
        targetRun !== run ||
        entry?.viewer !== viewer ||
        entry.sessionId !== sessionId
      )
        throw new Error('Upgrade wait expired. Try again.');
      if (!entry.done) {
        entry.expires = at + 60000;
        if (upgrade.force) entry.state.force?.();
        return status(upgrade.token, entry);
      }
      waits.delete(upgrade.token);
      if (entry.error) throw entry.error;
    }
    try {
      await start(sessionId);
      return { ok: true };
    } catch (e) {
      if (
        !(e instanceof PendingUpgrade) ||
        !request.waitForUpgrade ||
        waits.size >= 32
      )
        throw e;
      const token = globalThis.crypto.randomUUID();
      const entry: Waiting = {
        viewer,
        sessionId,
        expires: now() + 60000,
        state: {},
        done: false,
      };
      waits.set(token, entry);
      // Reuse desktop's ownership, instance and force-capability checks.
      void e
        .wait(
          (id, alias) =>
            id === 'harness:claude:' + sessionId ||
            id === 'harness:codex:' + sessionId ||
            (id.startsWith('harness:codex:') && alias === sessionId),
          (state) => {
            entry.state = state;
          },
          () => stopped() || entry.expires <= now(),
        )
        .then(
          () => {
            entry.done = true;
          },
          (error: unknown) => {
            entry.error =
              error instanceof Error ? error : new Error(String(error));
            entry.done = true;
          },
        );
      return status(token, entry);
    }
  };
}
