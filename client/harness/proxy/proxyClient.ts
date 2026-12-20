// Page-side client for the harness-proxy task: ensures the per-session task,
// waits until it is running, and exposes a ProxyHandle over task.call/listen.
import { native, taskEntryUrl } from 'ugly-app/native';
import { buildId } from '../../../shared/Build';
import {
  ChatItemSchema,
  ProxyEventSchema,
  ProxySnapshotSchema,
  RecoveryPointSchema,
  StatusSchema,
  UndoPreviewSchema,
  UndoResultSchema,
} from '../../../shared/harness/schemas';
import type {
  ApprovalDecision,
  ChatItem,
  HarnessKind,
  ProxyEvent,
  ProxySnapshot,
  ProxyState,
  RecoveryPoint,
  SubagentItem,
  UndoPreview,
  UndoResult,
} from '../../../shared/harness/types';
import { z } from 'zod';
import type { ViewerPing } from '../../../shared/harness/remote';
import {
  ChoiceResultSchema,
  ModelOptionSchema,
  type ChoiceResult,
  type ModelOption,
  type SessionChoice,
} from '../../../shared/harness/sessionChoice';
import { waitForTaskRunning } from '../../studio/hooks/taskReady';

const ProxyOkSchema = z.object({ ok: z.boolean() });
const SendReplySchema = z.object({
  ok: z.boolean(),
  queued: z.boolean().optional(),
});
const SubagentReplySchema = z.object({ items: z.array(ChatItemSchema) });
const InterruptReplySchema = z.object({
  ok: z.boolean(),
  queued: z.array(z.string()).optional(),
});

/** Parse a task reply; a malformed one is logged and thrown, never cast. */
function parseReply<S extends z.ZodType>(
  schema: S,
  raw: unknown,
  what: string,
): z.infer<S> {
  const r = schema.safeParse(raw);
  if (!r.success) {
    console.error(`harness proxy: malformed ${what} reply`, r.error.message);
    throw new Error(`The session sent a malformed ${what} reply.`);
  }
  return r.data;
}

export function proxyTaskId(harness: HarnessKind, sessionId: string): string {
  return `harness:${harness}:${sessionId}`;
}

export function sessionIdFromNew(): string {
  return crypto.randomUUID();
}

export interface ProxyHandle {
  id: string;
  attach(): Promise<ProxySnapshot>;
  onEvent(cb: (e: ProxyEvent) => void): () => void;
  /** queued: a turn was running, so the message waits and is sent when it ends. */
  send(text: string): Promise<{ queued: boolean }>;
  answer(approvalId: string, d: ApprovalDecision): Promise<{ ok: boolean }>;
  /** Stops the turn; returns queued messages that were not sent. */
  interrupt(): Promise<string[]>;
  setModel(model: string): Promise<void>;
  /** Move the session to this model, effort and ultracode, and keep it. */
  setChoice(c: SessionChoice): Promise<ChoiceResult>;
  /** The models Claude Code offers, with the effort levels each takes. */
  models(): Promise<ModelOption[]>;
  undoTurn(turn: number): Promise<UndoResult>;
  undoPreview(turn: number): Promise<UndoPreview>;
  recoveries(): Promise<RecoveryPoint[]>;
  restoreRecovery(ref: string): Promise<UndoResult>;
  /** Tell the proxy a viewer is still attached (it stops itself when idle and unwatched),
   *  and, with `v`, whether this view is visible and focused (for push notifications). */
  ping(v?: ViewerPing): Promise<void>;
  /** Stop the proxy task (and the Claude process it owns). */
  stop(): Promise<void>;
  /** Messages of one sub-agent this proxy saw live ([] when none). */
  subagent(toolUseId: string): Promise<ChatItem[]>;
  /** Stop one running sub-agent; ok false when it is not running in this proxy. */
  stopSubagent(toolUseId: string): Promise<{ ok: boolean }>;
}

export async function openProxy(o: {
  sessionId: string;
  cwd: string;
  resume: boolean;
  claudePath: string;
  model?: string;
  /** With it, Studio gives the task the user's session token (UGLY_AUTH_TOKEN), for reference uploads.
   *  Inside a task (no `location`) it is also where the proxy's bundle is loaded from. */
  origin?: string;
}): Promise<ProxyHandle> {
  const id = proxyTaskId('claude', o.sessionId);
  // A page loads the proxy from its own origin; the index task has no location, so a
  // relative entry would be one Studio cannot load.
  const entry = taskEntryUrl(
    'harness-proxy',
    buildId,
    typeof location === 'undefined' ? o.origin : undefined,
  );
  const ensure = async (): Promise<void> => {
    await native.task.ensure({
      id,
      entry,
      kind: 'harness-proxy',
      params: {
        sessionId: o.sessionId,
        cwd: o.cwd,
        resume: o.resume,
        claudePath: o.claudePath,
        ...(o.model !== undefined ? { model: o.model } : {}),
        ...(o.origin !== undefined ? { origin: o.origin } : {}),
      },
    });
    await waitForTaskRunning(id, () => native.task.enum());
  };
  await ensure();
  // A proxy whose Claude process ended stays in `error` until it exits by itself;
  // never reuse it: stop it and start a fresh one that resumes the session.
  let raw: unknown = null;
  try {
    raw = await native.task.call(id, 'status');
  } catch (e) {
    console.warn('harness proxy: status after start failed', e);
  }
  const st = StatusSchema.safeParse(raw);
  if (st.success && st.data.state === 'error') {
    await native.task.stop(id);
    await ensure();
  }
  return {
    id,
    async attach() {
      return parseReply(
        ProxySnapshotSchema,
        await native.task.call(id, 'attach'),
        'attach',
      );
    },
    onEvent(cb) {
      return native.task.listen(id, (event, data) => {
        if (event !== 'proxy') return;
        const r = ProxyEventSchema.safeParse(data);
        if (!r.success) {
          console.error(
            'harness proxy: dropped malformed event',
            r.error.message,
          );
          return;
        }
        cb(r.data);
      });
    },
    async send(text) {
      const r = parseReply(
        SendReplySchema,
        await native.task.call(id, 'send', { text }),
        'send',
      );
      return { queued: r.queued === true };
    },
    async answer(approvalId, decision) {
      const raw = await native.task.call(id, 'answer', {
        approvalId,
        decision,
      });
      const r = ProxyOkSchema.safeParse(raw);
      return { ok: r.success && r.data.ok };
    },
    async interrupt() {
      return (
        parseReply(
          InterruptReplySchema,
          await native.task.call(id, 'interrupt'),
          'interrupt',
        ).queued ?? []
      );
    },
    async setModel(model) {
      await native.task.call(id, 'setModel', { model });
    },
    async setChoice(c) {
      return parseReply(
        ChoiceResultSchema,
        await native.task.call(id, 'setChoice', c),
        'setChoice',
      );
    },
    async models() {
      return parseReply(
        z.array(ModelOptionSchema),
        await native.task.call(id, 'models'),
        'models',
      );
    },
    async undoTurn(turn) {
      return parseReply(
        UndoResultSchema,
        await native.task.call(id, 'undoTurn', { turn }),
        'undo',
      );
    },
    async undoPreview(turn) {
      return parseReply(
        UndoPreviewSchema,
        await native.task.call(id, 'undoPreview', { turn }),
        'undo preview',
      );
    },
    async recoveries() {
      return parseReply(
        z.array(RecoveryPointSchema),
        await native.task.call(id, 'recoveries'),
        'recoveries',
      );
    },
    async restoreRecovery(ref) {
      return parseReply(
        UndoResultSchema,
        await native.task.call(id, 'restoreRecovery', { ref }),
        'restore',
      );
    },
    async ping(v) {
      await native.task.call(id, 'ping', v);
    },
    async stop() {
      await native.task.stop(id);
    },
    async subagent(toolUseId) {
      return parseReply(
        SubagentReplySchema,
        await native.task.call(id, 'subagent', { toolUseId }),
        'subagent',
      ).items;
    },
    async stopSubagent(toolUseId) {
      const r = ProxyOkSchema.safeParse(
        await native.task.call(id, 'stopSubagent', { toolUseId }),
      );
      return { ok: r.success && r.data.ok };
    },
  };
}

const STATUS_TIMEOUT_MS = 1500;

export interface LiveProxyStatus {
  sessionId: string;
  state: ProxyState;
  pending: number;
  lastTurnEndedAt?: number;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`timed out after ${ms} ms`));
    }, ms);
  });
  return Promise.race([p, timeout]).finally(() => {
    clearTimeout(timer);
  });
}

/** Status of every running harness proxy task; one that errors or does not
 *  answer within 1500 ms (e.g. still loading a big transcript) is skipped. */
export async function liveProxyStatuses(): Promise<LiveProxyStatus[]> {
  const prefix = 'harness:';
  const running = (await native.task.enum()).filter(
    (t) => t.status === 'running' && t.id.startsWith(prefix),
  );
  const all = await Promise.all(
    running.map(async (t) => {
      try {
        const raw = await withTimeout(
          native.task.call(t.id, 'status'),
          STATUS_TIMEOUT_MS,
        );
        const r = StatusSchema.safeParse(raw);
        if (!r.success) {
          console.error(
            'harness proxy: malformed status from',
            t.id,
            r.error.message,
          );
          return null;
        }
        const s = r.data;
        return { sessionId: t.id.split(':').slice(2).join(':'), ...s };
      } catch (e) {
        console.warn('harness proxy: status failed for', t.id, e);
        return null;
      }
    }),
  );
  return all.filter((x): x is LiveProxyStatus => x !== null);
}

/** Pure reducer: fold one task event into a snapshot. */
export function applyProxyEvent(
  s: ProxySnapshot,
  e: ProxyEvent,
): ProxySnapshot {
  switch (e.type) {
    case 'items': {
      const items = [...s.items];
      for (const it of e.items) {
        const i = items.findIndex((x) => x.id === it.id);
        if (i >= 0) items[i] = it;
        else items.push(it);
      }
      const turn = items.reduce((m, x) => Math.max(m, x.turn), s.turn);
      return { ...s, items, turn };
    }
    case 'streaming':
      return { ...s, streamingText: e.text };
    case 'pending':
      return { ...s, pending: e.pending };
    case 'state': {
      const { error: _drop, ...rest } = s;
      void _drop;
      return {
        ...rest,
        state: e.state,
        ...(e.error !== undefined ? { error: e.error } : {}),
      };
    }
    case 'queued':
      return { ...s, queued: e.queued };
    case 'warning':
      return { ...s, warning: e.text };
    case 'usage':
      return { ...s, usage: { ...s.usage, ...e.usage } };
    case 'meta': {
      const next: ProxySnapshot = {
        ...s,
        slashCommands: e.slashCommands,
        // A pick that went back to the default may not know its name yet ('').
        model: e.choice !== undefined ? e.model : e.model || s.model,
        ...(e.choice !== undefined ? { choice: e.choice } : {}),
        ...(e.cliVersion !== undefined ? { cliVersion: e.cliVersion } : {}),
      };
      if (e.modelPending === null) delete next.modelPending;
      else if (e.modelPending !== undefined) next.modelPending = e.modelPending;
      return next;
    }
    case 'subItems': {
      // A sub-agent's own messages are for its history view; only the cards of agents it
      // started matter here (the header's running count).
      const cards = e.items.filter(
        (i): i is SubagentItem => i.kind === 'subagent',
      );
      if (!cards.length) return s;
      const byId = new Map((s.nestedAgents ?? []).map((c) => [c.id, c]));
      for (const c of cards) byId.set(c.id, c);
      return { ...s, nestedAgents: [...byId.values()] };
    }
  }
}
