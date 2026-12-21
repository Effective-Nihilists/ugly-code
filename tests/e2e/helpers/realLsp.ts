// The harness-lsp task, run in the Playwright runner instead of a Studio task
// host: a real LspPool with the real installer (ensureServer + realInstallIo)
// installing into `lspHome`, a temp folder. The page reaches it through two
// window bindings that a scripted UglyNative routes to:
//   window.__lspCall(method, payload)   for task.call {id: 'harness-lsp'}
//   window.__lspEvent(event, data)      pushed here, fanned out by the page to
//                                       its `task.event:harness-lsp` listeners
// Every call is recorded in `calls`, so a spec can also prove none were made.
import type { Page } from '@playwright/test';
import { z } from 'zod';
import {
  LspOpenRequestSchema,
  LspSendRequestSchema,
} from '../../../shared/harness/lspSchemas';
import { LspPool, spawnChild } from '../../../client/harness/lsp/pool';
import {
  ensureServer,
  realInstallIo,
} from '../../../client/harness/lsp/servers';

export interface RealLsp {
  pool: LspPool;
  calls: { method: string; payload: unknown }[];
  /** Every event sent to the page, oldest first. */
  events: { event: string; data: unknown }[];
  /** The page that gets the events (a test may swap pages). */
  attach(page: Page): Promise<void>;
  dispose(): void;
}

const KeySchema = z.object({ key: z.string() });

export function startRealLsp(lspHome: string): RealLsp {
  const io = realInstallIo(lspHome);
  const calls: RealLsp['calls'] = [];
  const events: RealLsp['events'] = [];
  let page: Page | null = null;
  // Events go out in order: each evaluate waits for the previous one.
  let chain: Promise<void> = Promise.resolve();
  const pool = new LspPool({
    ensure: (id, onState) => ensureServer(id, io, onState ?? (() => undefined)),
    spawn: spawnChild,
    emit: (event, data) => {
      events.push({ event, data });
      const p = page;
      if (p === null || p.isClosed()) return;
      chain = chain
        .then(() =>
          p.evaluate(
            ([e, d]) => {
              const w = window as unknown as {
                __lspEvent?: (e: string, d: unknown) => void;
              };
              w.__lspEvent?.(e, d);
            },
            [event, data] as const,
          ),
        )
        .catch(() => undefined); // the page navigated or closed
    },
    now: () => Date.now(),
  });

  const handle = async (method: string, payload: unknown): Promise<unknown> => {
    calls.push({ method, payload });
    switch (method) {
      case 'open':
        return pool.open(LspOpenRequestSchema.parse(payload));
      case 'send': {
        const r = LspSendRequestSchema.safeParse(payload);
        if (!r.success) return { ok: false, error: 'Invalid send request' };
        return pool.send(r.data.key, r.data.message);
      }
      case 'close':
        pool.close(KeySchema.parse(payload).key);
        return { ok: true };
      case 'status':
        return { servers: pool.status(), home: lspHome };
      default:
        throw new Error(`unknown task method: ${method}`);
    }
  };

  return {
    pool,
    calls,
    events,
    async attach(p) {
      page = p;
      await p.exposeFunction('__lspCall', handle);
    },
    dispose() {
      page = null;
      pool.dispose();
    },
  };
}
