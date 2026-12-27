import { ensureProxyTask } from './upgradeWait';
// Page-side client for the harness-proxy task: ensures the per-session task,
// waits until it is running, and exposes a ProxyHandle over task.call/listen.
import { type QueueEdit } from '../../../shared/harness/queueEdit';
import { HistoryPage } from '../../../shared/harness/historyPage';
import {
  SettingsRows,
  type SettingRow,
  type SettingsRequest,
} from '../../../shared/harness/agentSettings';
import type { CodexPermission } from '../../../shared/harness/codexPermissions';
import type { ClaudePermission } from '../../../shared/harness/claudePermissions';
import { native, taskEntryUrl, type TaskInfo } from 'ugly-app/native';
import taskBuilds from '../../../shared/TaskBuilds.json';
import {
  ProxyParamsSchema,
  ChatCursorSchema,
  ChatItemSchema,
  ProxyEventSchema,
  ProxySnapshotSchema,
  RecoveryPointSchema,
  StatusSchema,
  UndoPreviewSchema,
  UndoResultSchema,
} from '../../../shared/harness/schemas';
import type {
  AgentRow,
  ApprovalDecision,
  PendingApproval,
  ChatCursor,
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
import type { UsageLimits } from '../../../shared/harness/usageLimits';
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
import { STATUS_TIMEOUT_MS, withTimeout } from './withTimeout';

const buildId = taskBuilds['harness-proxy'].id;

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
  diagnostics?(): Record<string, unknown>;
  history?(before: string, exact?: boolean): Promise<HistoryPage>;
  attach(): Promise<ProxySnapshot>;
  onEvent(cb: (e: ProxyEvent) => void, onSilent?: () => void): () => void;
  /** Send one waiting message into the active Codex turn. */
  shell?(command: string): Promise<void>;
  editQueue?(req: QueueEdit): Promise<void>;
  steerQueued?(index: number, token: string): Promise<void>;
  /** queued: a turn was running, so the message waits and is sent when it ends. */
  send(text: string): Promise<{ queued: boolean }>;
  reviewApproval?: (
    preview: Pick<PendingApproval, 'id' | 'askedAt' | 'toolName'>,
    signal: AbortSignal,
  ) => Promise<{
    approval: PendingApproval;
    answer: (d: ApprovalDecision) => Promise<{ ok: boolean }>;
  }>;
  answer(approvalId: string, d: ApprovalDecision): Promise<{ ok: boolean }>;
  /** Stops the turn; returns queued messages that were not sent. */
  /** When recovering an idle queue, reject if another viewer has since started a turn. */
  interrupt(recoverAt?: ChatCursor): Promise<string[]>;
  setModel(model: string): Promise<void>;
  setClaudePermission?(mode: ClaudePermission): Promise<void>;
  setCodexPermission?(mode: CodexPermission): Promise<void>;
  setCodexFullAccess?(enabled: boolean): Promise<void>;
  /** Move the session to this model, effort and ultracode, and keep it. */
  setChoice(c: SessionChoice): Promise<ChoiceResult>;
  commands?(agents: boolean): Promise<SettingRow[]>;
  agentSettings?(request: SettingsRequest): Promise<SettingRow[]>;
  /** The models Claude Code offers, with the effort levels each takes. */
  models(): Promise<ModelOption[]>;
  undoTurn(turn: number): Promise<UndoResult>;
  undoPreview(turn: number): Promise<UndoPreview>;
  recoveries(): Promise<RecoveryPoint[]>;
  restoreRecovery(ref: string): Promise<UndoResult>;
  /** Tell the proxy a viewer is still attached (it stops itself when idle and unwatched),
   *  and, with `v`, whether this view is visible and focused (for push notifications). */
  ping(v?: ViewerPing): Promise<ChatCursor | undefined>;
  /** Stop the proxy task (and the Claude process it owns). */
  stop(): Promise<void>;
  /** Messages of one sub-agent this proxy saw live ([] when none). */
  subagent(toolUseId: string): Promise<ChatItem[]>;
  /** A saved conversation tail independent of the live task's routing. */
  savedTranscript?(): Promise<ProxySnapshot>;
  /** Stop one running sub-agent; ok false when it is not running in this proxy. */
  stopSubagent(toolUseId: string): Promise<{ ok: boolean }>;
}

/** A Codex proxy started for a new session: the page's id names the task, the thread id
 *  only exists once Codex started it. */
const ProxyTaskParamsSeenSchema = z.object({ resume: z.boolean() });

function incompatibleProxy(t: TaskInfo): boolean {
  return (
    t.kind === 'harness-proxy' &&
    !!t.buildId &&
    /^\d+$/.test(buildId) &&
    t.buildId !== buildId
  );
}

function needsUpgrade(t: TaskInfo, origin: string): boolean {
  return (
    t.kind === 'harness-proxy' &&
    t.origin === origin &&
    !!t.upgrade &&
    !!t.buildId &&
    /^\d+$/.test(t.buildId) &&
    BigInt(t.buildId) < BigInt(buildId) &&
    t.status === 'running'
  );
}

async function upgradeProxy(t: TaskInfo, origin: string): Promise<void> {
  const params = ProxyParamsSchema.parse(t.params);
  if (
    params.origin !== origin ||
    t.id !== proxyTaskId(params.harness, params.sessionId)
  )
    throw new Error('Cannot verify the session to upgrade.');
  await ensureProxyTask({
    id: t.id,
    kind: t.kind,
    entry: taskEntryUrl('harness-proxy', buildId, origin),
    params: { ...params, upgrading: true },
  });
  await waitForTaskRunning(t.id, () => native.task.enum());
}

// Concurrent explicit opens can target the same task. Share only its drain.
const upgrading = new Map<string, Promise<void>>();
function upgradeOnce(t: TaskInfo, origin: string) {
  const key = JSON.stringify([origin, t.id, t.instanceId, t.buildId]);
  const existing = upgrading.get(key);
  if (existing) return existing;
  const attempt = withTimeout(upgradeProxy(t, origin), 30000).finally(() => {
    upgrading.delete(key);
  });
  upgrading.set(key, attempt);
  return attempt;
}

function possiblePageTask(t: { id: string; params?: unknown }): boolean {
  const p = ProxyTaskParamsSeenSchema.safeParse(t.params);
  return t.id.startsWith('harness:codex:') && (!p.success || !p.data.resume);
}

// A writer that cannot speak our protocol is still live. Destructive
// operations must not confuse its absence from status polling with an exit.
export async function reservedProxySessions(): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const t of await withTimeout(native.task.enum(), 5000)) {
    if (
      !incompatibleProxy(t) ||
      (t.status !== 'running' && t.status !== 'starting')
    )
      continue;
    if (possiblePageTask(t) && !t.taskAlias)
      throw new Error(
        'A Codex task from an earlier version has no thread ID. Reopen that session before changing saved history.',
      );
    ids.add(t.taskAlias ?? t.id.split(':').slice(2).join(':'));
  }
  return ids;
}

// A targeted open only needs its direct writer, or (if absent) page-id
// writers that could own the thread. Never infer absence from a slow owner.
export async function versionedProxyTasks(
  origin = typeof location === 'undefined' ? undefined : location.origin,
  lookup?: { threadId: string },
) {
  const enumerate = () => withTimeout(native.task.enum(), 5000);
  let tasks = await enumerate();
  if (!/^\d+$/.test(buildId)) return tasks;
  // Enumeration runs on polling timers, even for the headless phone link.
  // Never ensure from a scan or probe a different version with status RPCs.
  if (!lookup || !origin) return tasks.filter((t) => !incompatibleProxy(t));
  const direct = proxyTaskId('codex', lookup.threadId);
  const hasDirect = tasks.some(
    (t) =>
      t.id === direct && (t.status === 'running' || t.status === 'starting'),
  );
  const named = tasks.find(
    (t) =>
      possiblePageTask(t) &&
      t.taskAlias === lookup.threadId &&
      (t.status === 'running' || t.status === 'starting'),
  );
  const owner = hasDirect ? direct : named?.id;
  const relevant = (t: TaskInfo) =>
    owner
      ? t.id === owner
      : t.id === direct ||
        (possiblePageTask(t) &&
          (!t.taskAlias || t.taskAlias === lookup.threadId));
  const starting = tasks.filter(
    (t) =>
      relevant(t) &&
      t.kind === 'harness-proxy' &&
      t.origin === origin &&
      t.id.startsWith('harness:codex:') &&
      t.status === 'starting',
  );
  if (starting.length) {
    await Promise.all(starting.map((t) => waitForTaskRunning(t.id, enumerate)));
    tasks = await enumerate();
  }
  const older = tasks.filter((t) => relevant(t) && needsUpgrade(t, origin));
  if (older.length) {
    await Promise.all(older.map((t) => upgradeOnce(t, origin)));
    tasks = await enumerate();
  }
  if (owner && !tasks.some((t) => t.id === owner && t.status === 'running'))
    throw new Error(CODEX_TASK_UNANSWERED);
  return tasks.filter((t) => relevant(t));
}

/** The task calls the Codex task lookup needs (UglyNative's by default). */
export interface CodexTaskLookup {
  enum(): Promise<{ id: string; status: string; params?: unknown }[]>;
  call(id: string, method: string, payload?: unknown): Promise<unknown>;
}

/** Status asks of a new-session Codex task before the open gives up on it. */
export const CODEX_STATUS_TRIES = 3;
/** Waits between those asks. */
const CODEX_STATUS_BACKOFF_MS = [500, 1500];

export const CODEX_TASK_UNANSWERED =
  'A new Codex session on this computer did not say which thread it runs. Try again in a moment.';

/**
 * The running Codex proxy task for this thread, or null.
 *
 * Codex picks its own thread id at `thread/start`, so a new Codex session is opened
 * with a page-chosen UUID: its task is `harness:codex:<pageId>` with params
 * `{ sessionId: pageId, resume: false }`, and the proxy reports the real thread id as
 * `snapshot.sessionId` (attach) and `sessionId` (status). The page then moves its URL to
 * the thread id. Reopening that id must reach the same task, never start a second
 * app-server on the thread: so a task named by the thread id wins, else any running
 * new-session Codex task whose status names this thread.
 *
 * A new-session task that cannot answer may be running this very thread, so its
 * status is asked again (with backoff) while it still runs; if one still cannot
 * answer, this throws CODEX_TASK_UNANSWERED rather than let the caller start a
 * second app-server on the thread.
 */
export async function findLiveCodexTaskIn(
  task: CodexTaskLookup,
  threadId: string,
  sleep: (ms: number) => Promise<void> = (ms) =>
    new Promise<void>((r) => {
      setTimeout(r, ms);
    }),
): Promise<string | null> {
  const direct = proxyTaskId('codex', threadId);
  const running = async (): Promise<{ id: string; params?: unknown }[]> =>
    (await task.enum()).filter(
      (t) => t.status === 'running' && t.id.startsWith('harness:codex:'),
    );
  let tasks = await running();
  if (tasks.some((t) => t.id === direct)) return direct;
  let fresh = tasks.filter(possiblePageTask).map((t) => t.id);
  for (let attempt = 0; ; attempt++) {
    if (fresh.length === 0) return null;
    const answers = await Promise.all(
      fresh.map(async (id): Promise<'hit' | 'miss' | 'unknown'> => {
        try {
          const r = StatusSchema.safeParse(
            await withTimeout(task.call(id, 'status'), STATUS_TIMEOUT_MS),
          );
          if (!r.success) return 'unknown';
          return r.data.sessionId === threadId ? 'hit' : 'miss';
        } catch (e) {
          console.warn('harness proxy: status failed for', id, e);
          return 'unknown';
        }
      }),
    );
    const hit = fresh.find((_, i) => answers[i] === 'hit');
    if (hit !== undefined) return hit;
    const unknown = fresh.filter((_, i) => answers[i] === 'unknown');
    if (unknown.length === 0) return null;
    if (attempt + 1 >= CODEX_STATUS_TRIES)
      throw new Error(CODEX_TASK_UNANSWERED);
    await sleep(CODEX_STATUS_BACKOFF_MS[attempt] ?? 1500);
    // A task that exited meanwhile is no longer in the way.
    tasks = await running();
    if (tasks.some((t) => t.id === direct)) return direct;
    fresh = unknown.filter((id) => tasks.some((t) => t.id === id));
  }
}

/** findLiveCodexTaskIn over UglyNative's tasks. */
export function findLiveCodexTask(
  threadId: string,
  origin?: string,
): Promise<string | null> {
  return findLiveCodexTaskIn(
    {
      enum: () => versionedProxyTasks(origin, { threadId }),
      call: (id, method, payload) => native.task.call(id, method, payload),
    },
    threadId,
  );
}

async function taskSettings(taskId: string, request: SettingsRequest) {
  return parseReply(
    SettingsRows,
    await native.task.call(taskId, 'agentSettings', request),
    'agentSettings',
  );
}

/** A settings view must never launch or replace a running session. */
export async function liveAgentSettings(
  harness: HarnessKind,
  sessionId: string,
  request: SettingsRequest,
) {
  const taskId =
    harness === 'codex'
      ? await findLiveCodexTask(sessionId)
      : proxyTaskId(harness, sessionId);
  if (!taskId) throw new Error('Session stopped.');
  return taskSettings(taskId, request);
}

export async function openProxy(o: {
  sessionId: string;
  cwd: string;
  resume: boolean;
  /** Absent: Claude (older callers). */
  harness?: HarnessKind;
  /** The harness's CLI by its absolute path. */
  cliPath: string;
  model?: string;
  /** With it, Studio gives the task the user's session token (UGLY_AUTH_TOKEN), for reference uploads.
   *  Inside a task (no `location`) it is also where the proxy's bundle is loaded from. */
  origin?: string;
}): Promise<ProxyHandle> {
  const harness = o.harness ?? 'claude';
  const canonical = proxyTaskId(harness, o.sessionId);
  // A Codex thread may already run under the task of the page id it was started with.
  const live =
    harness === 'codex' && o.resume
      ? await findLiveCodexTask(o.sessionId, o.origin)
      : null;
  let id = live ?? canonical;
  // A page loads the proxy from its own origin; the index task has no location, so a
  // relative entry would be one Studio cannot load.
  const entry = taskEntryUrl(
    'harness-proxy',
    buildId,
    typeof location === 'undefined' ? o.origin : undefined,
  );
  const ensure = async (): Promise<void> => {
    await ensureProxyTask({
      id,
      entry,
      kind: 'harness-proxy',
      params: {
        sessionId: o.sessionId,
        cwd: o.cwd,
        resume: o.resume,
        harness,
        cliPath: o.cliPath,
        // An older proxy bundle knows only claudePath.
        ...(harness === 'claude' ? { claudePath: o.cliPath } : {}),
        ...(o.model !== undefined ? { model: o.model } : {}),
        ...(o.origin !== undefined ? { origin: o.origin } : {}),
      },
    });
    await waitForTaskRunning(id, () => native.task.enum());
  };
  // ensure replaces a task if its bundle changed across a deploy. A live
  // Codex task still owns the writer lock, possibly with a turn in flight.
  if (!live) await ensure();
  // A proxy whose Claude process ended stays in `error` until it exits by itself;
  // never reuse it: stop it and start a fresh one that resumes the session.
  let raw: unknown = null;
  try {
    raw = await withTimeout(native.task.call(id, 'status'), STATUS_TIMEOUT_MS);
  } catch (e) {
    console.warn('harness proxy: status after start failed', e);
  }
  const st = StatusSchema.safeParse(raw);
  if (st.success && st.data.state === 'error') {
    await native.task.stop(id);
    // Start fresh under the session's own id (a Codex page-id task is done with).
    id = canonical;
    await ensure();
  }
  const taskId = id;
  // Only the chat controller owns the health check. Sub-agent views can
  // subscribe to the same task without masking a dead chat subscription.
  let monitor:
    | {
        silent: () => void;
        token?: string;
        timeout?: ReturnType<typeof setTimeout>;
      }
    | undefined;
  let missed = false;
  return {
    id: taskId,
    async history(before, exact = false) {
      return HistoryPage.parse(
        await withTimeout(
          native.task.call(taskId, 'historyPage', { before, exact }),
          150_000,
        ),
      );
    },
    async attach() {
      return parseReply(
        ProxySnapshotSchema,
        await withTimeout(native.task.call(taskId, 'attach'), 150_000),
        'attach',
      );
    },
    onEvent(cb, onSilent) {
      const watcher: typeof monitor = onSilent
        ? { silent: onSilent }
        : undefined;
      if (watcher) monitor = watcher;
      const off = native.task.listen(taskId, (event, data) => {
        if (event === 'exit' && watcher)
          console.warn('[chat-sync] task exited', taskId);
        if (event === 'proxy-probe' && watcher && data === watcher.token) {
          clearTimeout(watcher.timeout);
          delete watcher.token;
          if (missed) console.info('[chat-sync] event probe restored', taskId);
          missed = false;
          return;
        }
        if (event !== 'proxy') return;
        const r = ProxyEventSchema.safeParse(data);
        if (!r.success) {
          console.error(
            'harness proxy: dropped malformed event',
            taskId,
            r.error.issues
              .slice(0, 3)
              .map(({ code, path }) => ({ code, path })),
          );
          return;
        }
        cb(r.data);
      });
      return () => {
        if (watcher && monitor === watcher) {
          clearTimeout(watcher.timeout);
          monitor = undefined;
        }
        off();
      };
    },
    async shell(command) {
      parseReply(
        ProxyOkSchema,
        await native.task.call(taskId, 'shell', { command }),
        'shell',
      );
    },
    async editQueue(req) {
      parseReply(
        ProxyOkSchema,
        await native.task.call(taskId, 'editQueue', req),
        'editQueue',
      );
    },
    async steerQueued(index, token) {
      const reply = parseReply(
        ProxyOkSchema,
        await native.task.call(taskId, 'steerQueued', { index, token }),
        'steerQueued',
      );
      if (!reply.ok) throw new Error('Codex did not accept this message.');
    },
    async send(text) {
      const r = parseReply(
        SendReplySchema,
        await native.task.call(taskId, 'send', { text }),
        'send',
      );
      if (!r.ok) throw new Error('The session did not take the message.');
      return { queued: r.queued === true };
    },
    async answer(approvalId, decision) {
      const raw = await native.task.call(taskId, 'answer', {
        approvalId,
        decision,
      });
      const r = ProxyOkSchema.safeParse(raw);
      return { ok: r.success && r.data.ok };
    },
    async interrupt(recoverAt) {
      return (
        parseReply(
          InterruptReplySchema,
          await native.task.call(taskId, 'interrupt', recoverAt),
          'interrupt',
        ).queued ?? []
      );
    },
    async setModel(model) {
      await native.task.call(taskId, 'setModel', { model });
    },
    async setClaudePermission(mode) {
      await native.task.call(taskId, 'setClaudePermission', mode);
    },
    async setCodexPermission(mode) {
      await native.task.call(taskId, 'setCodexPermission', mode);
    },
    async setCodexFullAccess(enabled) {
      await native.task.call(taskId, 'setCodexFullAccess', { enabled });
    },
    async setChoice(c) {
      return parseReply(
        ChoiceResultSchema,
        await native.task.call(taskId, 'setChoice', c),
        'setChoice',
      );
    },
    async commands(agents) {
      return parseReply(
        SettingsRows,
        await native.task.call(taskId, 'commands', { agents }),
        'commands',
      );
    },
    async agentSettings(request) {
      return taskSettings(taskId, request);
    },
    async models() {
      return parseReply(
        z.array(ModelOptionSchema),
        await native.task.call(taskId, 'models'),
        'models',
      );
    },
    async undoTurn(turn) {
      return parseReply(
        UndoResultSchema,
        await native.task.call(taskId, 'undoTurn', { turn }),
        'undo',
      );
    },
    async undoPreview(turn) {
      return parseReply(
        UndoPreviewSchema,
        await native.task.call(taskId, 'undoPreview', { turn }),
        'undo preview',
      );
    },
    async recoveries() {
      return parseReply(
        z.array(RecoveryPointSchema),
        await native.task.call(taskId, 'recoveries'),
        'recoveries',
      );
    },
    async restoreRecovery(ref) {
      return parseReply(
        UndoResultSchema,
        await native.task.call(taskId, 'restoreRecovery', { ref }),
        'restore',
      );
    },
    async ping(v) {
      const watcher = monitor;
      // Set the token before the call: the event can precede the reply.
      const probe =
        watcher && v?.visible && !watcher.token
          ? crypto.randomUUID()
          : undefined;
      if (watcher && probe) watcher.token = probe;
      try {
        const raw = await withTimeout(
          native.task.call(taskId, 'ping', probe ? { ...v, probe } : v),
          8000,
        );
        const reply = z
          .object({
            cursor: ChatCursorSchema.optional(),
            probe: z.string().optional(),
          })
          .safeParse(raw).data;
        if (
          watcher &&
          probe &&
          watcher === monitor &&
          watcher.token === probe
        ) {
          if (reply?.probe !== probe)
            delete watcher.token; // legacy proxy
          else
            watcher.timeout = setTimeout(() => {
              delete watcher.token;
              if (watcher !== monitor) return;
              missed = true;
              watcher.silent();
            }, 3000);
        }
        return reply?.cursor;
      } catch (e) {
        if (watcher && watcher.token === probe) delete watcher.token;
        throw e;
      }
    },
    async stop() {
      await native.task.stop(taskId);
    },
    async subagent(toolUseId) {
      return parseReply(
        SubagentReplySchema,
        await native.task.call(taskId, 'subagent', { toolUseId }),
        'subagent',
      ).items;
    },
    async stopSubagent(toolUseId) {
      const r = ProxyOkSchema.safeParse(
        await native.task.call(taskId, 'stopSubagent', { toolUseId }),
      );
      return { ok: r.success && r.data.ok };
    },
  };
}

export interface LiveProxyStatus {
  draft?: { cwd: string; createdAt: number };
  updatePreview?: string;
  cursor?: ChatCursor;
  /** The session the task runs: for Codex the thread id it reports, else the id in the task id. */
  sessionId: string;
  harness: HarnessKind;
  state: ProxyState;
  pending: number;
  turnStartedAt?: number;
  lastTurnEndedAt?: number;
  /** Sub-agents running now. */
  agentNames?: string[];
  agentRows?: AgentRow[];
  agents?: number;
  /** The account's 5-hour and weekly windows as this proxy last heard them. */
  limits?: UsageLimits;
}

/** Status of every running harness proxy task; one that errors or does not
 *  answer within 1500 ms (e.g. still loading a big transcript) is skipped. */
export async function liveProxyStatuses(): Promise<LiveProxyStatus[]> {
  const running = (await withTimeout(native.task.enum(), 5000)).filter(
    (t) => t.status === 'running' && t.id.startsWith('harness:'),
  );
  const all = await Promise.all(
    running.map(async (t) => {
      // Reserve the live row without calling the wrong protocol. Opening it
      // explicitly can ensure its owner; a sidebar refresh never does.
      if (incompatibleProxy(t)) {
        const harness: HarnessKind = t.id.startsWith('harness:codex:')
          ? 'codex'
          : 'claude';
        const sessionId = t.taskAlias ?? t.id.split(':').slice(2).join(':');
        return { sessionId, harness, state: 'starting' as const, pending: 0 };
      }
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
        const { sessionId: reported, ...s } = r.data;
        const harness: HarnessKind = t.id.startsWith('harness:codex:')
          ? 'codex'
          : 'claude';
        const fromId = t.id.split(':').slice(2).join(':');
        const launch = ProxyParamsSchema.safeParse(t.params);
        return {
          ...s,
          harness,
          ...(launch.success &&
          !launch.data.resume &&
          launch.data.harness === harness &&
          (harness !== 'codex' || reported)
            ? { draft: { cwd: launch.data.cwd, createdAt: t.startedAt } }
            : {}),
          // A new Codex session's task keeps the page's id; its status names the thread.
          sessionId: harness === 'codex' ? (reported ?? fromId) : fromId,
        };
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
    case 'reset':
      return {
        ...s,
        items: [],
        pending: [],
        streamingText: '',
        promptSuggestion: '',
      };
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
        ...(e.codexTurnMode !== undefined
          ? { codexTurnMode: e.codexTurnMode }
          : {}),
        ...(e.codexTurnFullAccess !== undefined
          ? { codexTurnFullAccess: e.codexTurnFullAccess }
          : {}),
        ...(e.error !== undefined ? { error: e.error } : {}),
      };
    }
    case 'queued': {
      const next = { ...s, queued: e.queued };
      if (e.steerToken === undefined) delete next.steerToken;
      else next.steerToken = e.steerToken;
      return next;
    }
    case 'suggestion':
      return { ...s, promptSuggestion: e.text };
    case 'goal': {
      if (e.objective !== null) return { ...s, goal: e.objective };
      const next = { ...s };
      delete next.goal;
      return next;
    }
    case 'warning': {
      if (e.text) return { ...s, warning: e.text };
      const next = { ...s };
      delete next.warning;
      return next;
    }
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
        ...(e.sessionId !== undefined ? { sessionId: e.sessionId } : {}),
      };
      if (e.claudePermission !== undefined)
        next.claudePermission = e.claudePermission;
      if (e.codexMode !== undefined) next.codexMode = e.codexMode;
      if (e.codexFullAccess !== undefined)
        next.codexFullAccess = e.codexFullAccess;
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
