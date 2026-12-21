// Whether a session on this computer may be writing files, for Keep from the page
// and from a phone. Fails closed: a proxy that is silent or answers badly might be
// mid-turn, so it is busy.
import type { z } from 'zod';
import {
  ProxySnapshotSchema,
  StatusSchema,
} from '../../../shared/harness/schemas';
import { STATUS_TIMEOUT_MS, withTimeout } from '../proxy/withTimeout';
import type { HostTasks } from '../remote/remoteHost';
import { isBusy } from '../ui/compareModel';

type Tasks = Pick<HostTasks, 'liveSessions' | 'call'>;

/** A whole snapshot (a long chat) takes longer than a status; still inside the phone's wait. */
export const SNAPSHOT_TIMEOUT_MS = 10_000;

/** What a running session says of itself; null when it is silent or makes no sense. */
export async function sessionStatus(
  tasks: Pick<Tasks, 'call'>,
  sessionId: string,
): Promise<z.infer<typeof StatusSchema> | null> {
  try {
    const s = StatusSchema.safeParse(
      await withTimeout(tasks.call(sessionId, 'status'), STATUS_TIMEOUT_MS),
    );
    return s.success ? s.data : null;
  } catch {
    return null;
  }
}

/** Mid-turn, waiting on an answer, or with queued messages (only the snapshot has those). */
export async function snapshotRunning(
  tasks: Pick<Tasks, 'call'>,
  sessionId: string,
): Promise<boolean> {
  const r = ProxySnapshotSchema.safeParse(
    await tasks.call(sessionId, 'attach'),
  );
  if (!r.success) return true;
  const { state, queued } = r.data;
  return state === 'running' || state === 'needs_you' || queued.length > 0;
}

/** Those of `ids` that are working, waiting, queued or silent. */
export async function busySessions(
  tasks: Tasks,
  ids: string[],
  running: (id: string) => Promise<boolean> = (id) =>
    snapshotRunning(tasks, id),
): Promise<string[]> {
  const live = new Set(await tasks.liveSessions());
  const busy = await Promise.all(
    ids.map(async (sessionId) => {
      if (!live.has(sessionId)) return false;
      try {
        const s = await sessionStatus(tasks, sessionId);
        if (s === null || isBusy({ ...s, sessionId })) return true;
        return await withTimeout(running(sessionId), SNAPSHOT_TIMEOUT_MS);
      } catch {
        return true;
      }
    }),
  );
  return ids.filter((_, i) => busy[i]);
}
