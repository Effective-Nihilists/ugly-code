// Singleton Studio task `harness-lsp`: installs and runs language servers for
// the Code tab's editor. The page talks LSP through it: `send {key, message}`
// out, event `lsp {key, message}` in, `status` events for the header chip.
// Every payload is safeParsed. Servers install under `<lspHome>/.ugly-code/lsp`
// (param `lspHome`, default the user's home; tests pass a temp folder).
import { defineTask, taskContext } from 'ugly-app/native';
import { homedir } from 'node:os';
import { z } from 'zod';
import {
  LspOpenRequestSchema,
  LspSendRequestSchema,
  LspStatusEventSchema,
} from '../../../shared/harness/lspSchemas';
import { LspPool, spawnChild, versionsInUse } from './pool';
import { ensureServer, maybeUpdate, realInstallIo } from './servers';

const ParamsSchema = z.object({ lspHome: z.string().optional() }).nullish();
const params = ParamsSchema.safeParse(taskContext().params);
if (!params.success) {
  console.error('harness-lsp: bad params', params.error.message);
}
const home = (params.success ? params.data?.lspHome : undefined) ?? homedir();
const io = realInstallIo(home);
const ctx = taskContext();

const pool: LspPool = new LspPool({
  ensure: (id, onState) => ensureServer(id, io, onState ?? (() => undefined)),
  spawn: spawnChild,
  emit: (event, data) => {
    ctx.emit(event, data);
    if (event === 'status') afterStatus(data);
  },
  now: () => Date.now(),
});

// Once a server is ready, check for an update in the background. Versions any
// running server uses are never pruned.
function afterStatus(data: unknown): void {
  const r = LspStatusEventSchema.safeParse(data);
  if (!r.success || r.data.state !== 'ready') return;
  const id = r.data.serverId;
  void maybeUpdate(id, io, versionsInUse(home, id, pool.running())).catch(
    (e: unknown) => {
      console.error(`[lsp] update check of ${id} failed`, e);
    },
  );
}

const KeySchema = z.object({ key: z.string() });

function parse<S extends z.ZodType>(
  schema: S,
  p: unknown,
  what: string,
): z.infer<S> {
  const r = schema.safeParse(p);
  if (!r.success) {
    console.error(`harness-lsp: bad ${what} payload`, r.error.message);
    throw new Error(`harness-lsp: bad ${what} payload: ${r.error.message}`);
  }
  return r.data;
}

// Children die with the task. The host stops a task with a signal, and
// 'exit' does not run on one, so each signal disposes the pool, then exits.
process.on('exit', () => {
  pool.dispose();
});
const SIGNAL_CODES = { SIGTERM: 15, SIGINT: 2, SIGHUP: 1 } as const;
for (const [sig, n] of Object.entries(SIGNAL_CODES)) {
  process.once(sig, () => {
    pool.dispose();
    process.exit(128 + n);
  });
}

defineTask({
  upgrade: 'replace',
  onCall: {
    open: (p: unknown) => pool.open(parse(LspOpenRequestSchema, p, 'open')),
    send: (p: unknown) => {
      const r = LspSendRequestSchema.safeParse(p);
      if (!r.success) return { ok: false, error: 'Invalid send request' };
      return pool.send(r.data.key, r.data.message);
    },
    close: (p: unknown) => {
      pool.close(parse(KeySchema, p, 'close').key);
      return { ok: true };
    },
    status: () => ({ servers: pool.status(), home }),
  },
});
