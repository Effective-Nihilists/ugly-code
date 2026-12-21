// Page side of the harness-lsp task: ensures the singleton task, opens servers,
// and gives @codemirror/lsp-client a Transport per server key. One shared
// task.listen subscription for the whole page dispatches by key.
import type { Transport } from '@codemirror/lsp-client';
import { native, taskEntryUrl } from 'ugly-app/native';
import { buildId } from '../../../shared/Build';
import {
  LSP_TASK_ID,
  LspMessageEventSchema,
  LspOkReplySchema,
  LspOpenReplySchema,
  LspStatusEventSchema,
  LspStatusReplySchema,
  type LspOpenReply,
  type LspOpenRequest,
  type LspStatusEvent,
} from '../../../shared/harness/lspSchemas';
import { waitForTaskRunning } from '../../studio/hooks/taskReady';
import type { z } from 'zod';

const handlers = new Map<string, Set<(message: string) => void>>();
const statusListeners = new Set<(e: LspStatusEvent) => void>();
let unlisten: (() => void) | null = null;
let ready: Promise<void> | null = null;
/** Set by resetLspTask: the next ensure renews the shared subscription. */
let renewListen = false;

function onEvent(event: string, data: unknown): void {
  if (event === 'lsp') {
    const r = LspMessageEventSchema.safeParse(data);
    if (!r.success) {
      console.error(
        'harness-lsp: dropped malformed lsp event',
        r.error.message,
      );
      return;
    }
    for (const h of [...(handlers.get(r.data.key) ?? [])]) h(r.data.message);
  } else if (event === 'status') {
    const r = LspStatusEventSchema.safeParse(data);
    if (!r.success) {
      console.error(
        'harness-lsp: dropped malformed status event',
        r.error.message,
      );
      return;
    }
    for (const cb of [...statusListeners]) cb(r.data);
  }
}

/** The page's one subscription; `renew` replaces it (a new task was started). */
function listen(renew = false): void {
  if (unlisten && !renew) return;
  unlisten?.();
  unlisten = native.task.listen(LSP_TASK_ID, onEvent);
}

function parseReply<S extends z.ZodType>(
  schema: S,
  raw: unknown,
  what: string,
): z.infer<S> {
  const r = schema.safeParse(raw);
  if (!r.success) {
    console.error(`harness-lsp: malformed ${what} reply`, r.error.message);
    throw new Error(`The language server task sent a malformed ${what} reply.`);
  }
  return r.data;
}

export function ensureLspTask(): Promise<void> {
  ready ??= (async () => {
    const { reused } = await native.task.ensure({
      id: LSP_TASK_ID,
      entry: taskEntryUrl('harness-lsp', buildId),
      kind: 'harness-lsp',
    });
    await waitForTaskRunning(LSP_TASK_ID, () => native.task.enum());
    // A replaced task drops the host listener: subscribe again.
    listen(!reused || renewListen);
    renewListen = false;
  })().catch((e: unknown) => {
    ready = null;
    throw e;
  });
  return ready;
}

/**
 * Forget the cached task: the next call ensures it again (starting it if it
 * died) and renews the page's subscription. Call on Retry or after a failed
 * task call.
 */
export function resetLspTask(): void {
  ready = null;
  renewListen = true;
}

export async function lspOpen(req: LspOpenRequest): Promise<LspOpenReply> {
  await ensureLspTask();
  const raw = await native.task.call(LSP_TASK_ID, 'open', req);
  return parseReply(LspOpenReplySchema, raw, 'open');
}

export async function lspClose(key: string): Promise<void> {
  await ensureLspTask();
  parseReply(
    LspOkReplySchema,
    await native.task.call(LSP_TASK_ID, 'close', { key }),
    'close',
  );
}

export async function lspStatus(): Promise<
  z.infer<typeof LspStatusReplySchema>
> {
  await ensureLspTask();
  return parseReply(
    LspStatusReplySchema,
    await native.task.call(LSP_TASK_ID, 'status', {}),
    'status',
  );
}

/**
 * A Transport for server `key`. Sends go out in order (each waits for the
 * previous call); a failed send is logged, and lsp-client's request timeout
 * surfaces it to the editor.
 */
export function taskTransport(key: string): Transport {
  let chain: Promise<void> = Promise.resolve();
  return {
    send(message) {
      chain = chain
        .then(async () => {
          const r = LspOkReplySchema.safeParse(
            await native.task.call(LSP_TASK_ID, 'send', { key, message }),
          );
          if (!r.success) {
            console.error('harness-lsp: malformed send reply', r.error.message);
          } else if (!r.data.ok) {
            console.error(`harness-lsp: send to ${key} failed`, r.data.error);
          }
        })
        .catch((e: unknown) => {
          console.error(`harness-lsp: send to ${key} failed`, e);
        });
    },
    subscribe(handler) {
      listen();
      const set = handlers.get(key) ?? new Set();
      set.add(handler);
      handlers.set(key, set);
    },
    unsubscribe(handler) {
      const set = handlers.get(key);
      set?.delete(handler);
      if (set?.size === 0) handlers.delete(key);
    },
  };
}

export function onLspStatus(cb: (e: LspStatusEvent) => void): () => void {
  listen();
  statusListeners.add(cb);
  return () => {
    statusListeners.delete(cb);
  };
}
