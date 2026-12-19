// Studio background task: one per session (id `harness:claude:<sessionId>`), owns a
// SessionProxy so the Claude instance outlives the page. Params arrive at start via
// task.ensure({ params }); every onCall payload is zod-validated.
import { defineTask, taskContext, createNodeUglyNative } from 'ugly-app/native';
import { getSessionMessages, query } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { ApprovalDecisionSchema, ProxyParamsSchema } from '../../../shared/harness/schemas';
import { restoreTurn, takeTurnSnapshot } from '../git/turnSnapshots';
import { SessionProxy, type ProxyDeps } from './SessionProxy';

const g = globalThis as typeof globalThis & { UglyNative?: unknown };
g.UglyNative = createNodeUglyNative();

const t = taskContext();

const parsed = ProxyParamsSchema.safeParse(t.params);
if (!parsed.success) {
  throw new Error(`harness-proxy: invalid task params: ${parsed.error.message}`);
}
const params = parsed.data;

const deps: ProxyDeps = {
  startQuery: (prompt, options) => query({ prompt, options }),
  loadHistory: (sessionId, cwd) => getSessionMessages(sessionId, { dir: cwd }),
  snapshot: async (turn) => {
    await takeTurnSnapshot(params.cwd, params.sessionId, turn);
  },
  restore: (turn) => restoreTurn(params.cwd, params.sessionId, turn),
  emit: (e) => {
    t.emit('proxy', e);
  },
  setTaskSnapshot: (s) => {
    t.setSnapshot(s);
  },
  now: () => Date.now(),
};

const proxy = new SessionProxy(params, deps);
// Calls made before start finishes wait for it; a failed start rejects every call.
const started = proxy.start();
started.catch((e: unknown) => {
  console.error('harness-proxy: start failed', e);
});

const SendP = z.object({ text: z.string() });
const AnswerP = z.object({ approvalId: z.string(), decision: ApprovalDecisionSchema });
const ModelP = z.object({ model: z.string().min(1) });
const UndoP = z.object({ turn: z.number().int().nonnegative() });

function parse<S extends z.ZodType>(schema: S, payload: unknown, method: string): z.infer<S> {
  const r = schema.safeParse(payload);
  if (!r.success) throw new Error(`harness-proxy ${method}: bad payload: ${r.error.message}`);
  return r.data;
}

defineTask({
  onCall: {
    attach: async () => {
      await started;
      return proxy.attach();
    },
    status: async () => {
      await started;
      const s = proxy.attach();
      return { state: s.state, pending: s.pending.length };
    },
    send: async (p: unknown) => {
      const { text } = parse(SendP, p, 'send');
      await started;
      await proxy.send(text);
      return { ok: true };
    },
    answer: async (p: unknown) => {
      const { approvalId, decision } = parse(AnswerP, p, 'answer');
      await started;
      return proxy.answer(approvalId, decision);
    },
    interrupt: async () => {
      await started;
      await proxy.interrupt();
      return { ok: true };
    },
    setModel: async (p: unknown) => {
      const { model } = parse(ModelP, p, 'setModel');
      await started;
      await proxy.setModel(model);
      return { ok: true };
    },
    undoTurn: async (p: unknown) => {
      const { turn } = parse(UndoP, p, 'undoTurn');
      await started;
      await proxy.undoTurn(turn);
      return { ok: true };
    },
  },
});
