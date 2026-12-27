import type { UpgradeWait } from '../proxy/upgradeWait';
import {
  readApproval,
  ApprovalPart,
} from '../../../shared/harness/approvalReview';
// A ProxyHandle for a session on another computer, over the relay. The phone's
// session page uses the same controller and chat as the desktop through it. Chat,
// answers and undo go over the relay; model switch and stop stay on the desktop.
import { LEGACY_LINK } from './linkRecovery';
import { HistoryChunk, readChunks } from '../../../shared/harness/historyPage';
import { z } from 'zod';
import {
  StartReplySchema,
  HistoryPageSchema,
  RemoteListResultSchema,
  RemoteSnapshotSchema,
  type RemoteListResult,
} from '../../../shared/harness/remote';
import {
  ChatCursorSchema,
  RecoveryPointSchema,
  RenameSessionReplySchema,
  UndoPreviewSchema,
  UndoResultSchema,
} from '../../../shared/harness/schemas';
import type { ProxyEvent, ProxySnapshot } from '../../../shared/harness/types';
import type { ProxyHandle } from '../proxy/proxyClient';
import { LostReply, type PageRelay } from './remoteClient';
import { callParsed } from './remoteSources';

export const SEND_LOST =
  'No answer from your computer. This message may already have been sent.';
export const PHONE_ONLY =
  'Not available from the phone. Use the desktop for this.';

const SendReplySchema = z.object({
  ok: z.boolean(),
  queued: z.boolean().optional(),
});
const OkSchema = z.object({ ok: z.boolean() });
const InterruptSchema = z.object({
  ok: z.boolean(),
  queued: z.array(z.string()).optional(),
});

export async function sendRemoteMessage(
  relay: PageRelay,
  computerId: string,
  sessionId: string,
  text: string,
  targetRun?: string,
) {
  // Saved-history sends can race the live view attaching after resume.
  // Never broadcast a mutation to find out which desktop is current.
  if (!targetRun) {
    const link = await relay
      .call(computerId, 'attach', { sessionId }, RemoteSnapshotSchema)
      .catch((error: unknown) => {
        if (error instanceof LostReply)
          throw new Error(
            'Your computer did not answer. Your message was not sent.',
          );
        throw error;
      });
    if (!link.direct) throw new Error(LEGACY_LINK);
    targetRun = link.run;
  }
  const r = await relay
    .call(
      computerId,
      'send',
      { sessionId, targetRun, direct: true, payload: { text } },
      SendReplySchema,
    )
    .catch((e: unknown) => {
      throw e instanceof LostReply ? new Error(SEND_LOST) : e;
    });
  return { queued: r.queued === true };
}

export function openRemoteProxy(o: {
  relay: PageRelay;
  computerId: string;
  sessionId: string;
  /** Events were lost (a gap in their sequence): attach again. */
  onGap: () => void;
}): ProxyHandle {
  const { relay, computerId, sessionId } = o;
  // One desktop can have several links with independent sequence numbers.
  // Attach discovers a link. Subsequent calls stay on its event stream.
  let targetRun: string | undefined;
  let direct = false;
  const target = () =>
    targetRun ? { targetRun, ...(direct ? { direct: true } : {}) } : {};
  const call = <S extends z.ZodType>(
    method: string,
    schema: S,
    payload?: unknown,
  ) =>
    relay.call(
      computerId,
      method,
      {
        sessionId,
        ...(method === 'attach' ? {} : target()),
        ...(payload !== undefined ? { payload } : {}),
      },
      schema,
    );

  const pingSchema = OkSchema.extend({
    cursor: ChatCursorSchema.optional(),
    host: z
      .object({
        observed: ChatCursorSchema.optional(),
        posted: z.number(),
        failed: z.number(),
        delivered: z.number().nullable(),
        renewals: z.number(),
      })
      .optional(),
    run: z.string().optional(),
    seq: z.number().optional(),
  });
  let lastSeq: number | null = null; // null until the first snapshot
  let run: string | null = null; // the link run the snapshot's seq belongs to
  let held: { seq: number; e: ProxyEvent; run: string }[] = [];
  const cbs = new Set<(e: ProxyEvent) => void>();
  let gapped = false;
  let draining = false;
  let duplicates = 0;
  let received: number | undefined;
  let heartbeat: z.infer<typeof pingSchema> | undefined;
  const diagnostics = () => ({
    run,
    lastSeq,
    received,
    duplicates,
    held: held.length,
    heartbeat,
  });

  const gap = (reason: string): void => {
    if (!gapped) {
      gapped = true;
      console.warn('[chat-sync] relay gap', {
        sessionId,
        reason,
        ...diagnostics(),
      });
      o.onGap();
    }
  };

  const deliver = (seq: number, e: ProxyEvent, from: string): void => {
    if (lastSeq === null || (draining && from === run)) {
      held.push({ seq, e, run: from });
      return;
    }
    // The computer link restarted: its numbers start over, so nothing lines up.
    if (from !== run) {
      // Old links share the same task cursor but have independent relay
      // counters. Check task progress on the heartbeat instead of bouncing
      // between links on every event.
      if (!targetRun && !e.cursor) gap('run changed');
      return;
    }
    if (seq <= lastSeq) {
      duplicates++;
      return;
    } // already in the snapshot
    if (seq !== lastSeq + 1) {
      gap('out of order');
      return;
    }
    lastSeq = seq;
    for (const cb of cbs) cb(e);
  };

  const off = relay.onEvent(computerId, sessionId, (seq, e, from) => {
    received = seq;
    deliver(seq, e, from);
  });

  const unsupported = (): Promise<never> =>
    Promise.reject(new Error(PHONE_ONLY));

  return {
    id: `remote:${computerId}:${sessionId}`,
    diagnostics,
    history: (before, exact) =>
      readChunks((p) => call('historyChunk', HistoryChunk, p), before, exact),
    async attach(): Promise<ProxySnapshot> {
      const r = await call('attach', RemoteSnapshotSchema).catch(
        (error: unknown) => {
          // A failed repair must not suppress the next heartbeat's gap.
          gapped = false;
          throw error;
        },
      );
      // An in-place refresh keeps receiving events while the read is in flight.
      // The controller replays those past the task cursor, so never rewind the relay.
      lastSeq = run === r.run ? Math.max(lastSeq ?? 0, r.seq) : r.seq;
      run = r.run;
      direct = r.direct === true;
      targetRun = direct || r.supportsTargetRun ? r.run : undefined;
      gapped = false;
      // Keep buffering until the caller installs the snapshot. Otherwise
      // a live event can overtake the early events waiting for this timer.
      if (!held.length) return r.snap;
      draining = true;
      // After the caller has installed the snapshot: events newer than it, in order.
      setTimeout(() => {
        draining = false;
        const early = held;
        held = [];
        // Early events of an older run are already inside the snapshot.
        for (const h of early
          .filter((x) => x.run === run)
          .sort((a, b) => a.seq - b.seq))
          deliver(h.seq, h.e, h.run);
      }, 0);
      return r.snap;
    },
    onEvent(cb) {
      cbs.add(cb);
      return () => {
        cbs.delete(cb);
        if (cbs.size === 0) off();
      };
    },
    async editQueue(request) {
      if (!(await call('editQueue', OkSchema, request)).ok)
        throw new Error('Could not edit the queue.');
    },
    async steerQueued(index, token) {
      if (!(await call('steerQueued', OkSchema, { index, token })).ok)
        throw new Error('Could not steer the active turn.');
    },
    async send(text) {
      return sendRemoteMessage(
        relay,
        computerId,
        sessionId,
        text,
        direct ? targetRun : undefined,
      );
    },
    async reviewApproval(preview, signal) {
      const { approval, token } = await readApproval(preview, signal, (p) =>
        call('approvalChunk', ApprovalPart, p),
      );
      return {
        approval,
        answer: (decision) =>
          call('answer', OkSchema, {
            approvalId: approval.id,
            decision,
            reviewToken: token,
          }),
      };
    },
    async answer(approvalId, decision) {
      return call('answer', OkSchema, { approvalId, decision });
    },
    async interrupt(recoverAt) {
      return (await call('interrupt', InterruptSchema, recoverAt)).queued ?? [];
    },
    async ping(v) {
      const visible = v?.visible ?? true;
      const selected = targetRun;
      const reply = await call('ping', pingSchema, { visible }).catch(
        (err: unknown) => {
          if (selected && selected === targetRun) gap('link unavailable');
          throw err;
        },
      );
      heartbeat = reply;
      if (
        visible &&
        lastSeq !== null &&
        reply.run !== undefined &&
        (reply.run !== run
          ? !reply.cursor
          : reply.seq !== undefined && reply.seq > lastSeq)
      )
        gap('heartbeat');
      else return reply.cursor;
    },
    setModel: unsupported,
    // The phone shows the pick; it is changed on the computer.
    setChoice: unsupported,
    models: unsupported,
    // Undo replies are checked like the phone's sources (one malformed-reply message).
    undoTurn: (turn) =>
      callParsed(
        relay,
        computerId,
        'undoTurn',
        { sessionId, ...target(), payload: { turn } },
        UndoResultSchema,
      ),
    undoPreview: (turn) =>
      callParsed(
        relay,
        computerId,
        'undoPreview',
        { sessionId, ...target(), payload: { turn } },
        UndoPreviewSchema,
      ),
    recoveries: () =>
      callParsed(
        relay,
        computerId,
        'recoveries',
        { sessionId, ...target() },
        z.array(RecoveryPointSchema),
      ),
    restoreRecovery: (ref) =>
      callParsed(
        relay,
        computerId,
        'restoreRecovery',
        { sessionId, ...target(), payload: { ref } },
        UndoResultSchema,
      ),
    stop: unsupported,
    savedTranscript: async () =>
      (await call('sessionHistory', HistoryPageSchema, {})).snap,
    subagent: async (id) =>
      (
        await readChunks(
          (p) => call('historyChunk', HistoryChunk, p),
          id,
          false,
          id,
        )
      ).items,
    stopSubagent: (toolUseId) => call('stopSubagent', OkSchema, { toolUseId }),
  };
}

/** The sessions on one computer (fails when it is offline or not the caller's);
 *  `include`: one to list even when it is not among the newest. */
export function listRemoteSessions(
  relay: PageRelay,
  computerId: string,
  o: { include?: string; timeoutMs?: number } = {},
): Promise<RemoteListResult> {
  return relay.call(
    computerId,
    'list',
    {
      timeoutMs: o.timeoutMs ?? 6000,
      ...(o.include !== undefined ? { payload: { include: o.include } } : {}),
    },
    RemoteListResultSchema,
  );
}

export async function markRemoteSessionsSeen(
  computerId: string,
  relay: PageRelay,
  marks: { sessionId: string; at: number }[],
): Promise<void> {
  await relay.call(
    computerId,
    'markSessionsSeen',
    { payload: marks },
    OkSchema,
  );
}

/** Star or unstar a session on its computer (the one list every device shows). */
export async function setRemoteFavorite(
  relay: PageRelay,
  computerId: string,
  sessionId: string,
  favorite: boolean,
): Promise<void> {
  await relay.call(
    computerId,
    'setFavorite',
    { payload: { sessionId, favorite } },
    OkSchema,
  );
}

/** Name a session on its computer; resolves to the name as saved. */
export async function renameRemoteSession(
  relay: PageRelay,
  computerId: string,
  sessionId: string,
  title: string,
): Promise<string> {
  const r = await relay.call(
    computerId,
    'renameSession',
    { payload: { sessionId, title } },
    RenameSessionReplySchema,
  );
  if (!r.ok) throw new Error(r.error);
  return r.title;
}

/** Resume a session that has no proxy on its computer. */
export async function startRemoteSession(
  relay: PageRelay,
  computerId: string,
  sessionId: string,
  wait?: {
    signal: AbortSignal;
    show: (state: UpgradeWait & { token: string }) => void;
  },
): Promise<void> {
  let offer: { token: string; run: string; force: boolean } | undefined;
  for (;;) {
    wait?.signal.throwIfAborted();
    const reply = await relay.call(
      computerId,
      'start',
      {
        ...(offer ? { targetRun: offer.run, direct: true } : {}),
        payload: {
          sessionId,
          ...(wait ? { waitForUpgrade: true } : {}),
          ...(offer
            ? { upgrade: { token: offer.token, force: offer.force } }
            : {}),
        },
        timeoutMs: 30000,
      },
      StartReplySchema,
    );
    wait?.signal.throwIfAborted();
    if (reply.ok) return;
    if (!wait) throw new Error('Waiting for the previous task to finish.');
    const next: { run: string; token: string; force: boolean } =
      offer?.token === reply.token
        ? offer
        : { run: reply.run, token: reply.token, force: false };
    offer = next;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1000);
      wait.show({
        token: next.token,
        stopping: reply.stopping || next.force,
        unsupported: reply.unsupported,
        ...(reply.canForce && !next.force
          ? {
              force: () => {
                clearTimeout(timer);
                next.force = true;
                wait.show({ token: next.token, stopping: true });
                resolve();
              },
            }
          : {}),
      });
    });
  }
}
