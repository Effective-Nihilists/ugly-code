// Page side of the harness-lsp task: ensures the singleton task, opens servers,
// and gives @codemirror/lsp-client a Transport per server key. One shared
// task.listen subscription for the whole page dispatches by key.
import type { Transport } from '@codemirror/lsp-client';
import { native, taskEntryUrl } from 'ugly-app/native';
import taskBuilds from '../../../shared/TaskBuilds.json';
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

const buildId = taskBuilds['harness-lsp'].id;

const handlers = new Map<string, Set<(message: string) => void>>();
const statusListeners = new Set<(e: LspStatusEvent) => void>();
let unlisten: (() => void) | null = null;
let ready: Promise<void> | null = null;
/** Set by resetLspTask: the next ensure renews the shared subscription. */
let renewListen = false;
/** Bumps with every reset: a failure from before it says nothing about the task now. */
let taskEpoch = 0;
/** An ensure is running: it may replace an older build of the task, which then exits. */
let ensuring = false;

export interface LspDown {
  /** Only this server; absent when the whole task went. */
  key?: string;
  /** This page is replacing the task, so what it is opening now goes to the new one. */
  replacing: boolean;
}
const downListeners = new Set<(d: LspDown) => void>();

/** Servers went without a status event: the task exited, or no longer takes messages. */
export function onLspDown(cb: (d: LspDown) => void): () => void {
  downListeners.add(cb);
  return () => {
    downListeners.delete(cb);
  };
}

function down(d: LspDown): void {
  for (const cb of [...downListeners]) cb(d);
}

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
  } else if (event === 'exit') {
    // A crash, or another tab on a newer build replaced the task (after every deploy).
    if (!ensuring) resetLspTask();
    down({ replacing: ensuring });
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
    ensuring = true;
    const { reused } = await native.task.ensure({
      id: LSP_TASK_ID,
      entry: taskEntryUrl('harness-lsp', buildId),
      kind: 'harness-lsp',
    });
    await waitForTaskRunning(LSP_TASK_ID, () => native.task.enum());
    // A replaced task drops the host listener: subscribe again.
    listen(!reused || renewListen);
    renewListen = false;
  })()
    .catch((e: unknown) => {
      ready = null;
      throw e;
    })
    .finally(() => {
      ensuring = false;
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
  taskEpoch++;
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
 * previous call). A failed send is logged and reported to onLspDown; after it, or once
 * the client has left, nothing more is sent.
 */
export function taskTransport(key: string): Transport {
  let chain: Promise<void> = Promise.resolve();
  let closed = false;
  return {
    send(message) {
      let epoch = taskEpoch;
      chain = chain
        .then(async () => {
          if (closed) return;
          epoch = taskEpoch;
          const r = LspOkReplySchema.safeParse(
            await native.task.call(LSP_TASK_ID, 'send', { key, message }),
          );
          if (!r.success) {
            console.error('harness-lsp: malformed send reply', r.error.message);
          } else if (!r.data.ok) {
            closed = true;
            console.error(`harness-lsp: send to ${key} failed`, r.data.error);
            down({ key, replacing: false });
          }
        })
        .catch((e: unknown) => {
          if (closed) return;
          closed = true;
          console.error(`harness-lsp: send to ${key} failed`, e);
          if (epoch !== taskEpoch) return;
          resetLspTask();
          down({ replacing: false });
        });
    },
    subscribe(handler) {
      listen();
      closed = false;
      const set = handlers.get(key) ?? new Set();
      set.add(handler);
      handlers.set(key, set);
    },
    unsubscribe(handler) {
      const set = handlers.get(key);
      set?.delete(handler);
      if (set?.size === 0) handlers.delete(key);
      closed = true;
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
