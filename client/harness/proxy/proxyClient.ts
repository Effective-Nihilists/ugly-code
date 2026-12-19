// Page-side client for the harness-proxy task: ensures the per-session task,
// waits until it is running, and exposes a ProxyHandle over task.call/listen.
import { native, taskEntryUrl } from 'ugly-app/native';
import { buildId } from '../../../shared/Build';
import {
  ProxyEventSchema,
  ProxySnapshotSchema,
  StatusSchema,
} from '../../../shared/harness/schemas';
import type {
  ApprovalDecision,
  HarnessKind,
  ProxyEvent,
  ProxySnapshot,
  ProxyState,
} from '../../../shared/harness/types';
import { z } from 'zod';
import { waitForTaskRunning } from '../../studio/hooks/taskReady';

const ProxyOkSchema = z.object({ ok: z.boolean() });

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
  send(text: string): Promise<void>;
  answer(approvalId: string, d: ApprovalDecision): Promise<{ ok: boolean }>;
  interrupt(): Promise<void>;
  setModel(model: string): Promise<void>;
  undoTurn(turn: number): Promise<void>;
}

export async function openProxy(o: {
  sessionId: string;
  cwd: string;
  resume: boolean;
  claudePath: string;
  model?: string;
}): Promise<ProxyHandle> {
  const id = proxyTaskId('claude', o.sessionId);
  await native.task.ensure({
    id,
    entry: taskEntryUrl('harness-proxy', buildId),
    kind: 'harness-proxy',
    params: {
      sessionId: o.sessionId,
      cwd: o.cwd,
      resume: o.resume,
      claudePath: o.claudePath,
      ...(o.model !== undefined ? { model: o.model } : {}),
    },
  });
  await waitForTaskRunning(id, () => native.task.enum());
  return {
    id,
    async attach() {
      const raw = await native.task.call(id, 'attach');
      return ProxySnapshotSchema.parse(raw);
    },
    onEvent(cb) {
      return native.task.listen(id, (event, data) => {
        if (event !== 'proxy') return;
        const r = ProxyEventSchema.safeParse(data);
        if (!r.success) {
          console.error('harness proxy: dropped malformed event', r.error.message);
          return;
        }
        cb(r.data);
      });
    },
    async send(text) {
      await native.task.call(id, 'send', { text });
    },
    async answer(approvalId, decision) {
      const raw = await native.task.call(id, 'answer', { approvalId, decision });
      const r = ProxyOkSchema.safeParse(raw);
      return { ok: r.success && r.data.ok };
    },
    async interrupt() {
      await native.task.call(id, 'interrupt');
    },
    async setModel(model) {
      await native.task.call(id, 'setModel', { model });
    },
    async undoTurn(turn) {
      await native.task.call(id, 'undoTurn', { turn });
    },
  };
}

/** Status of every running harness proxy task; one that errors is skipped. */
export async function liveProxyStatuses(): Promise<
  { sessionId: string; state: ProxyState; pending: number }[]
> {
  const prefix = 'harness:';
  const running = (await native.task.enum()).filter(
    (t) => t.status === 'running' && t.id.startsWith(prefix),
  );
  const out: { sessionId: string; state: ProxyState; pending: number }[] = [];
  for (const t of running) {
    try {
      const s = StatusSchema.parse(await native.task.call(t.id, 'status'));
      out.push({ sessionId: t.id.split(':').slice(2).join(':'), ...s });
    } catch (e) {
      console.warn('harness proxy: status failed for', t.id, e);
    }
  }
  return out;
}

/** Pure reducer: fold one task event into a snapshot. */
export function applyProxyEvent(s: ProxySnapshot, e: ProxyEvent): ProxySnapshot {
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
      return { ...rest, state: e.state, ...(e.error !== undefined ? { error: e.error } : {}) };
    }
    case 'usage':
      return { ...s, usage: { ...s.usage, ...e.usage } };
    case 'meta':
      return { ...s, slashCommands: e.slashCommands, model: e.model || s.model };
  }
}
