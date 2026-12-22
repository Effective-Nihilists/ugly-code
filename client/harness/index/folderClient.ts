// Page-side calls for the New session folder picker, answered by the
// harness-index task (node). Every reply is safeParsed.
import { native } from 'ugly-app/native';
import { z } from 'zod';
import {
  FindReposReplySchema,
  ListDirReplySchema,
  PickerStartReplySchema,
  type FindReposReply,
  type PickerStartReply,
} from '../../../shared/harness/folderSchemas';
import type { HarnessKind } from '../../../shared/harness/types';
import { ensureIndexTask, INDEX_TASK_ID } from './indexClient';

export type FolderListing = Exclude<
  z.infer<typeof ListDirReplySchema>,
  { error: string }
>;

export async function call<S extends z.ZodType>(
  schema: S,
  method: string,
  payload: unknown,
): Promise<z.infer<S>> {
  await ensureIndexTask();
  const r = schema.safeParse(
    await native.task.call(INDEX_TASK_ID, method, payload),
  );
  if (!r.success) {
    console.error(`harness-index: malformed ${method} reply`, r.error.message);
    throw new Error(`The session index sent a malformed ${method} reply.`);
  }
  return r.data;
}

/** Home folder and where the picker opens: the last folder used, else home. */
export function pickerStart(): Promise<PickerStartReply> {
  return call(PickerStartReplySchema, 'pickerStart', {});
}

export async function listDir(path: string): Promise<FolderListing> {
  const r = await call(ListDirReplySchema, 'listDir', { path });
  if ('error' in r) throw new Error(r.error);
  return r;
}

export function findRepos(refresh = false): Promise<FindReposReply> {
  return call(FindReposReplySchema, 'findRepos', { refresh });
}

/** Remember the folder, and the Claude / Codex pick when given. */
export async function setLastFolder(
  path: string,
  harness?: HarnessKind,
): Promise<void> {
  await call(z.object({ ok: z.boolean() }), 'setLastFolder', {
    path,
    ...(harness !== undefined ? { harness } : {}),
  });
}
