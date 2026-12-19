// Page-side client for the harness-index task: ensures the singleton task, then
// lists sessions (our own live proxies are passed along, so they are never watch_only).
import { native, taskEntryUrl } from 'ugly-app/native';
import { z } from 'zod';
import { buildId } from '../../../shared/Build';
import {
  IndexHistoryReplySchema,
  IndexTotalsSchema,
  SessionRowSchema,
} from '../../../shared/harness/schemas';
import type { ChatItem, SessionRow } from '../../../shared/harness/types';
import { waitForTaskRunning } from '../../studio/hooks/taskReady';

export const INDEX_TASK_ID = 'harness-index';
const OkSchema = z.object({ ok: z.boolean() });

let ready: Promise<void> | null = null;

function ensureIndexTask(): Promise<void> {
  ready ??= (async () => {
    await native.task.ensure({
      id: INDEX_TASK_ID,
      entry: taskEntryUrl('harness-index', buildId),
      kind: 'harness-index',
    });
    await waitForTaskRunning(INDEX_TASK_ID, () => native.task.enum());
  })().catch((e: unknown) => {
    ready = null;
    throw e;
  });
  return ready;
}

export async function listSessionRowsFromTask(live: string[]): Promise<SessionRow[]> {
  await ensureIndexTask();
  const raw = await native.task.call(INDEX_TASK_ID, 'list', { live });
  return z.array(SessionRowSchema).parse(raw);
}

export async function sessionTotals(live: string[]) {
  await ensureIndexTask();
  return IndexTotalsSchema.parse(await native.task.call(INDEX_TASK_ID, 'totals', { live }));
}

export async function deleteSessionViaTask(
  sessionId: string,
  cwd: string,
  live: string[],
): Promise<{ ok: boolean }> {
  await ensureIndexTask();
  const raw = await native.task.call(INDEX_TASK_ID, 'deleteSession', { sessionId, cwd, live });
  const r = OkSchema.safeParse(raw);
  return { ok: r.success && r.data.ok };
}

/** Transcript of a watch-only session (the page cannot run the SDK itself). */
export async function readSessionHistory(
  sessionId: string,
  cwd: string,
): Promise<{ items: ChatItem[]; turn: number }> {
  await ensureIndexTask();
  const raw = await native.task.call(INDEX_TASK_ID, 'history', { sessionId, cwd });
  const r = IndexHistoryReplySchema.parse(raw);
  if ('error' in r) throw new Error(r.error);
  return r;
}
