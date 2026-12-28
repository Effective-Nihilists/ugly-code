import { recoverLegacyIndex } from './legacyBoot';
import {
  ArchivePage,
  type ArchiveRequest,
} from '../../../shared/harness/codexArchive';
import { FileAck, type FileChunk } from '../../../shared/harness/chatFiles';
// Page-side client for the harness-index task: ensures the singleton task, then
// lists sessions (our own live proxies are passed along, so those rows read as running).
import {
  SettingsRows,
  type SettingRow,
  type SettingsRequest,
} from '../../../shared/harness/agentSettings';
import {
  ReviewReply,
  type ReviewQuery,
  type ReviewResult,
} from '../../../shared/harness/codeReview';
import { withTimeout } from '../proxy/withTimeout';
import { native, taskEntryUrl } from 'ugly-app/native';
import { z } from 'zod';
import taskBuilds from '../../../shared/TaskBuilds.json';
import {
  AiReadFileResultSchema,
  AiScanSchema,
  AiWriteResultSchema,
  type AiEditRequest,
  type AiInsertRequest,
  type AiNoteRequest,
  type AiReadFileRequest,
  type AiRemoveRequest,
  type AiScanRequest,
} from '../../../shared/harness/aiCommentSchemas';
import {
  ComputerHealthSchema,
  PROD_ORIGIN,
  type ComputerHealth,
} from '../../../shared/harness/remote';
import {
  ChangedSinceReplySchema,
  ChangesCommitsReplySchema,
  ChangesDiffReplySchema,
  ChangesTurnsReplySchema,
  FavoritesReplySchema,
  IndexTotalsSchema,
  RenameSessionReplySchema,
  SeenStateSchema,
  SessionReposReplySchema,
  SessionWorkReplySchema,
  SessionRowSchema,
  SubagentHistoryReplySchema,
  SubagentMetaSchema,
} from '../../../shared/harness/schemas';
import type {
  ChatItem,
  HarnessKind,
  SessionRow,
} from '../../../shared/harness/types';
import type { CommitInfo } from '../git/commitLog';
import type { DiffScope } from '../git/turnSnapshots';
import { waitForTaskRunning } from '../../studio/hooks/taskReady';
import {
  ForkCompareSchema,
  ForkComparePayloadSchema,
  ForkCreatePayloadSchema,
  ForkCreateResultSchema,
  ForkDiffPayloadSchema,
  ForkDiffSchema,
  ForkKeepPayloadSchema,
  ForkKeepResultSchema,
  ForkRecordSchema,
  type ForkCompare,
  type ForkCreateResult,
  type ForkDiff,
  type ForkKeepResult,
  type ForkRecord,
} from '../../../shared/harness/forks';

const buildId = taskBuilds['harness-index'].id;

export const INDEX_TASK_ID = 'harness-index';
const OkSchema = z.object({ ok: z.boolean() });

/** Parse a task reply; a malformed one is logged and thrown, never cast. */
function parseReply<S extends z.ZodType>(
  schema: S,
  raw: unknown,
  what: string,
): z.infer<S> {
  const r = schema.safeParse(raw);
  if (!r.success) {
    console.error(`harness-index: malformed ${what} reply`, r.error.message);
    throw new Error(`The session index sent a malformed ${what} reply.`);
  }
  return r.data;
}

let ready: Promise<void> | null = null;

export function ensureIndexTask(): Promise<void> {
  if (ready) return ready;
  const entry = taskEntryUrl(INDEX_TASK_ID, buildId);
  // A graceful replacement gets 10s to drain and then Studio waits up to
  // 20s for readiness. Keep all the home panels on one startup throughout.
  // A delayed start acknowledgement can outlive the actual startup. Only
  // accept a running task owned by this origin at the exact requested build.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  let phase = 'ensure';
  let lastStatus = 'unobserved';
  const observed = new Promise<void>((resolve) => {
    const probe = async () => {
      try {
        const t = (await native.task.enum()).find(
          (t) => t.id === INDEX_TASK_ID,
        );
        if (finished) return;
        lastStatus = t
          ? t.status + (t.buildId === buildId ? ' (current)' : ' (other build)')
          : 'absent';
        if (
          t?.kind === INDEX_TASK_ID &&
          t.status === 'running' &&
          t.entry === entry &&
          t.buildId === buildId &&
          t.origin === window.location.origin
        ) {
          console.info(
            '[session-index] confirmed running task during slow startup',
            buildId,
          );
          resolve();
          return;
        }
      } catch {
        /* The original ensure still reports host failures. */
      }
      if (!finished) timer = setTimeout(() => void probe(), 2000);
    };
    timer = setTimeout(() => void probe(), 8000);
  });
  const start = (async () => {
    await native.task
      .ensure({
        id: INDEX_TASK_ID,
        entry,
        kind: 'harness-index',
        // With an origin, Studio gives the task the user's session token, which
        // the computer link (phone access) uses. Not secret; no token in params.
        // Production builds always link to production; only a dev build (Vite dev
        // server) links to the server it is served from.
        params: {
          origin: import.meta.env.DEV ? window.location.origin : PROD_ORIGIN,
        },
      })
      .catch((error: unknown) => recoverLegacyIndex(error, buildId));
    phase = 'readiness';
    await waitForTaskRunning(INDEX_TASK_ID, () => native.task.enum());
  })();
  const attempt = withTimeout(Promise.race([start, observed]), 45000)
    .finally(() => {
      finished = true;
      clearTimeout(timer);
    })
    .catch((e: unknown) => {
      console.warn(
        '[session-index] startup failed',
        buildId,
        phase,
        lastStatus,
        e instanceof Error ? e.message : 'unknown',
      );
      if (ready === attempt) ready = null;
      throw e;
    });
  ready = attempt;
  return ready;
}

export async function listSessionRowsFromTask(
  live: string[],
): Promise<SessionRow[]> {
  const current = ensureIndexTask();
  await current;
  try {
    const raw = await withTimeout(
      native.task.call(INDEX_TASK_ID, 'list', { live }),
      10000,
    );
    return parseReply(z.array(SessionRowSchema), raw, 'list');
  } catch (e) {
    // The task may have exited since its first successful ensure. Let the
    // next poll ensure it again, without stopping a live phone connection.
    if (ready === current) ready = null;
    console.warn(
      '[session-index] list failed; will recheck task',
      e instanceof Error ? e.name : 'unknown',
    );
    throw e;
  }
}

export async function sessionTotals(live: string[]) {
  await ensureIndexTask();
  return parseReply(
    IndexTotalsSchema,
    await native.task.call(INDEX_TASK_ID, 'totals', { live }),
    'totals',
  );
}

export async function deleteSessionViaTask(
  sessionId: string,
  cwd: string,
  live: string[],
  harness: HarnessKind = 'claude',
): Promise<{ ok: boolean }> {
  await ensureIndexTask();
  const raw = await native.task.call(INDEX_TASK_ID, 'deleteSession', {
    sessionId,
    cwd,
    live,
    harness,
  });
  const r = OkSchema.safeParse(raw);
  return { ok: r.success && r.data.ok };
}

export interface SubagentHistory {
  meta: z.infer<typeof SubagentMetaSchema> | null;
  items: ChatItem[];
  omitted: number;
  /** Transcript size; the view stops polling when it stops growing. */
  bytes: number;
}

/** A sub-agent's messages from its transcript or (Codex) its rollout (last 300, long fields cut); meta null when not on disk yet. */
export async function readSubagentHistory(
  cwd: string,
  sessionId: string,
  toolUseId: string,
  agentId?: string,
  harness: HarnessKind = 'claude',
): Promise<SubagentHistory> {
  await ensureIndexTask();
  const raw = await native.task.call(INDEX_TASK_ID, 'subagentHistory', {
    cwd,
    sessionId,
    toolUseId,
    ...(agentId !== undefined ? { agentId } : {}),
    ...(harness === 'codex' ? { harness } : {}),
  });
  const r = parseReply(SubagentHistoryReplySchema, raw, 'subagentHistory');
  if ('error' in r) throw new Error(r.error);
  return r;
}

/** Favorite session ids, newest first. */
export async function listFavoritesFromTask(): Promise<string[]> {
  await ensureIndexTask();
  return parseReply(
    FavoritesReplySchema,
    await native.task.call(INDEX_TASK_ID, 'listFavorites', {}),
    'listFavorites',
  ).ids;
}

/** Star or unstar a session; returns the new list. */
export async function setFavoriteViaTask(
  sessionId: string,
  favorite: boolean,
): Promise<string[]> {
  await ensureIndexTask();
  return parseReply(
    FavoritesReplySchema,
    await native.task.call(INDEX_TASK_ID, 'setFavorite', {
      sessionId,
      favorite,
    }),
    'setFavorite',
  ).ids;
}

/** Give a session a name of the user's own; returns it as saved. */
export async function renameSessionViaTask(
  sessionId: string,
  title: string,
): Promise<string> {
  const r = parseReply(
    RenameSessionReplySchema,
    await callFresh('renameSession', { sessionId, title }),
    'renameSession',
  );
  if (!r.ok) throw new Error(r.error);
  return r.title;
}

/** When each session was last looked at, and when seen-tracking began. */
export async function listSeenFromTask(): Promise<{
  since: number;
  seen: Record<string, number>;
}> {
  await ensureIndexTask();
  return parseReply(
    SeenStateSchema,
    await native.task.call(INDEX_TASK_ID, 'listSeen', {}),
    'listSeen',
  );
}

export async function markManySeenViaTask(
  marks: { sessionId: string; at: number }[],
): Promise<{ since: number; seen: Record<string, number> }> {
  return parseReply(
    SeenStateSchema,
    await callFresh('markManySeen', marks),
    'markManySeen',
  );
}

/** Record that a session was looked at `at` (ms); returns the new state. */
export async function markSeenViaTask(
  sessionId: string,
  at: number,
): Promise<{ since: number; seen: Record<string, number> }> {
  await ensureIndexTask();
  return parseReply(
    SeenStateSchema,
    await native.task.call(INDEX_TASK_ID, 'markSeen', { sessionId, at }),
    'markSeen',
  );
}

/** Files new or edited since the session's first snapshot; null when it has no snapshots. */
export async function readChangedSince(
  cwd: string,
  sessionId: string,
): Promise<{
  root: string;
  entries: { path: string; change: 'new' | 'edited' }[];
} | null> {
  await ensureIndexTask();
  const r = parseReply(
    ChangedSinceReplySchema,
    await native.task.call(INDEX_TASK_ID, 'changedSince', { cwd, sessionId }),
    'changedSince',
  );
  if ('error' in r) throw new Error(r.error);
  return r.changes;
}

/** Turn numbers that have a hidden snapshot for this session. */
export async function listSessionTurns(
  cwd: string,
  sessionId: string,
): Promise<number[]> {
  await ensureIndexTask();
  const r = parseReply(
    ChangesTurnsReplySchema,
    await native.task.call(INDEX_TASK_ID, 'turns', { cwd, sessionId }),
    'turns',
  );
  if (!Array.isArray(r)) throw new Error(r.error);
  return r;
}

/** Diff text for a scope (null: not a git repository). Capped by the task at 2 MB. */
export async function readScopeDiff(
  cwd: string,
  sessionId: string,
  scope: DiffScope,
  sessionCwd: string,
): Promise<{ diff: string | null; truncated: boolean; committed: string[] }> {
  await ensureIndexTask();
  const r = parseReply(
    ChangesDiffReplySchema,
    await native.task.call(INDEX_TASK_ID, 'diff', {
      cwd,
      sessionId,
      scope,
      sessionCwd,
    }),
    'diff',
  );
  if ('error' in r) throw new Error(r.error);
  return {
    diff: r.diff,
    truncated: r.truncated === true,
    committed: r.committed ?? [],
  };
}

/** The last 20 commits of the repo at cwd. */
export async function listRecentCommits(cwd: string): Promise<CommitInfo[]> {
  await ensureIndexTask();
  const r = parseReply(
    ChangesCommitsReplySchema,
    await native.task.call(INDEX_TASK_ID, 'commits', { cwd }),
    'commits',
  );
  if (!Array.isArray(r)) throw new Error(r.error);
  return r;
}

export type SessionReposInfo =
  | { kind: 'single'; root: string }
  | {
      kind: 'multi';
      repos: { root: string; touched: number; dirty: number }[];
      partial: boolean;
    };

/** The repos a session works in: cwd's repo, or for a folder of repos the ones it touched or left dirty. */
export async function findSessionRepos(
  cwd: string,
  paths: string[],
  sessionId: string,
): Promise<SessionReposInfo> {
  await ensureIndexTask();
  const r = parseReply(
    SessionReposReplySchema,
    await native.task.call(INDEX_TASK_ID, 'repos', {
      cwd,
      paths: paths.slice(0, 5000),
      sessionId,
    }),
    'repos',
  );
  if ('error' in r) throw new Error(r.error);
  return r;
}

/** Every file the session changed, committed or not, from its whole transcript. */
export async function readSessionWork(
  cwd: string,
  sessionId: string,
): Promise<z.infer<typeof SessionWorkReplySchema>> {
  const r = parseReply(
    z.union([SessionWorkReplySchema, z.object({ error: z.string() })]),
    await callFresh('sessionWork', { cwd, sessionId }),
    'sessionWork',
  );
  if ('error' in r) throw new Error(r.error);
  return r;
}

// ---- Phone access (the computer link lives in this task) ----

const ComputerSchema = z.object({ id: z.string(), name: z.string() });
export type ComputerInfo = z.infer<typeof ComputerSchema>;
const RemoteStatusSchema = z.object({
  direct: z.boolean().optional(),
  enabled: z.boolean(),
  reason: z.string().optional(),
  signedOut: z.boolean().optional(),
  origin: z.string().optional(),
  connected: z.boolean(),
  registered: z.boolean(),
  error: z.string().optional(),
  watching: z.number(),
  // A task from an older build does not send these yet.
  alwaysOn: z.boolean().default(false),
  askedAlwaysOn: z.boolean().default(false),
  alwaysOnError: z.string().optional(),
});
export type RemoteLinkStatus = z.infer<typeof RemoteStatusSchema>;

/** A task from an older build has no computer link: stop it once so a fresh one starts. */
async function callFresh(method: string, payload?: unknown): Promise<unknown> {
  await ensureIndexTask();
  try {
    return await native.task.call(INDEX_TASK_ID, method, payload);
  } catch (e) {
    if (
      !/unknown task method/i.test(e instanceof Error ? e.message : String(e))
    )
      throw e;
    await native.task.stop(INDEX_TASK_ID);
    ready = null;
    await ensureIndexTask();
    return native.task.call(INDEX_TASK_ID, method, payload);
  }
}

export async function uploadChatFile(sessionId: string, part: FileChunk) {
  return FileAck.parse(await callFresh('uploadChunk', { sessionId, part }));
}

export async function codexArchiveViaTask(
  request: ArchiveRequest,
): Promise<ArchivePage> {
  return parseReply(
    ArchivePage,
    await callFresh('codexArchive', request),
    'codexArchive',
  );
}

export async function personalSettings(
  harness: 'codex' | 'claude',
  request: SettingsRequest,
): Promise<SettingRow[]> {
  return parseReply(
    SettingsRows,
    await callFresh('personalSettings', { harness, request }),
    'personalSettings',
  );
}

export async function listAgentFiles(
  harness: 'codex' | 'claude',
  cwd: string,
  skills: boolean,
): Promise<SettingRow[]> {
  return parseReply(
    SettingsRows,
    await callFresh('agentFiles', { harness, cwd, skills }),
    'agentFiles',
  );
}

export async function thisComputer(): Promise<ComputerInfo> {
  return parseReply(ComputerSchema, await callFresh('computer'), 'computer');
}

export async function renameThisComputer(name: string): Promise<ComputerInfo> {
  return parseReply(
    ComputerSchema,
    await callFresh('renameComputer', { name }),
    'rename',
  );
}

export async function remoteLinkStatus(): Promise<RemoteLinkStatus> {
  return parseReply(
    RemoteStatusSchema,
    await callFresh('remoteStatus'),
    'remote status',
  );
}

/**
 * Switch phone access on or off on this computer. `alwaysOn` is the answer to
 * "keep it running at login" (omit it to keep the saved answer).
 */
export async function setPhoneAccess(
  enabled: boolean,
  alwaysOn?: boolean,
): Promise<RemoteLinkStatus> {
  return parseReply(
    RemoteStatusSchema,
    await callFresh('setPhoneAccess', {
      enabled,
      ...(alwaysOn !== undefined ? { alwaysOn } : {}),
    }),
    'phone access',
  );
}

/** Run this computer's read-only health checks now (the desktop checklist). */
export async function machineChecks(): Promise<ComputerHealth> {
  return parseReply(
    ComputerHealthSchema,
    await callFresh('machineChecks'),
    'machine checks',
  );
}

/** The index task's sign-in ended: start it again so Studio hands it the current token. */
export async function restartIndexTask(): Promise<void> {
  await native.task.stop(INDEX_TASK_ID);
  ready = null;
  await ensureIndexTask();
}

/** This computer's id without ever restarting the index task (for redirects from a URL). */
export async function thisComputerIfRunning(): Promise<ComputerInfo | null> {
  const running = (await native.task.enum()).some(
    (t) => t.id === INDEX_TASK_ID && t.status === 'running',
  );
  if (!running) return null;
  try {
    return parseReply(
      ComputerSchema,
      await native.task.call(INDEX_TASK_ID, 'computer'),
      'computer',
    );
  } catch {
    return null;
  }
}

// ---- Narrow @ai comment writes (an older running task lacks these: callFresh restarts it) ----

export async function insertAiCommentViaTask(r: AiInsertRequest) {
  return parseReply(
    AiWriteResultSchema,
    await callFresh('aiInsert', r),
    'aiInsert',
  );
}

export async function editAiCommentViaTask(r: AiEditRequest) {
  return parseReply(
    AiWriteResultSchema,
    await callFresh('aiEdit', r),
    'aiEdit',
  );
}

export async function removeAiCommentViaTask(r: AiRemoveRequest) {
  return parseReply(
    AiWriteResultSchema,
    await callFresh('aiRemove', r),
    'aiRemove',
  );
}

/** Tell the task a comment body was saved from the Code view, so it counts as inserted here. */
export async function noteAiCommentViaTask(
  r: AiNoteRequest,
): Promise<{ ok: boolean }> {
  return parseReply(OkSchema, await callFresh('aiNote', r), 'aiNote');
}

export async function readFileViaTask(r: AiReadFileRequest) {
  return parseReply(
    AiReadFileResultSchema,
    await callFresh('aiReadFile', r),
    'aiReadFile',
  );
}

export async function scanAiCommentsViaTask(r: AiScanRequest) {
  return parseReply(AiScanSchema, await callFresh('aiScan', r), 'aiScan');
}

// ---- Forks (an older running task lacks these: callFresh restarts it) ----

const ErrorReplySchema = z.object({ error: z.string() });

/** Check a payload before it leaves the page; a bad one is a bug here. */
function checkPayload<S extends z.ZodType>(
  schema: S,
  p: unknown,
  what: string,
): z.infer<S> {
  const r = schema.safeParse(p);
  if (!r.success) {
    console.error(`harness-index: bad ${what} payload`, r.error.message);
    throw new Error(`Invalid ${what} request.`);
  }
  return r.data;
}

/** Make a fork of a session at a finished turn (worktree + conversation copy). */
export async function createFork(
  p: z.input<typeof ForkCreatePayloadSchema>,
): Promise<ForkCreateResult> {
  const payload = checkPayload(ForkCreatePayloadSchema, p, 'forkCreate');
  return parseReply(
    ForkCreateResultSchema,
    await callFresh('forkCreate', payload),
    'forkCreate',
  );
}

/** Every fork record, or those of one family. */
export async function listForks(rootSessionId?: string): Promise<ForkRecord[]> {
  return parseReply(
    z.array(ForkRecordSchema),
    await callFresh(
      'forkList',
      rootSessionId !== undefined ? { rootSessionId } : {},
    ),
    'forkList',
  );
}

export async function compareForks(
  p: z.input<typeof ForkComparePayloadSchema>,
): Promise<ForkCompare | { error: string }> {
  const payload = checkPayload(ForkComparePayloadSchema, p, 'forkCompare');
  return parseReply(
    z.union([ForkCompareSchema, ErrorReplySchema]),
    await callFresh('forkCompare', payload),
    'forkCompare',
  );
}

export async function diffForks(
  p: z.input<typeof ForkDiffPayloadSchema>,
): Promise<ForkDiff | { error: string }> {
  const payload = checkPayload(ForkDiffPayloadSchema, p, 'forkDiff');
  return parseReply(
    z.union([ForkDiffSchema, ErrorReplySchema]),
    await callFresh('forkDiff', payload),
    'forkDiff',
  );
}

/** Keep one side's files in the main folder; both forks leave their worktrees. */
export async function keepFork(
  p: z.input<typeof ForkKeepPayloadSchema>,
): Promise<ForkKeepResult> {
  const payload = checkPayload(ForkKeepPayloadSchema, p, 'forkKeep');
  return parseReply(
    ForkKeepResultSchema,
    await callFresh('forkKeep', payload),
    'forkKeep',
  );
}

export async function reviewQuery<Q extends ReviewQuery>(
  query: Q,
): Promise<Extract<ReviewResult, { kind: Q['kind'] }>> {
  const out = parseReply(
    ReviewReply,
    await callFresh('codeReview', query),
    'codeReview',
  );
  if (out.kind === 'error') throw new Error(out.error);
  if (out.kind !== query.kind)
    throw new Error('Unexpected code review response');
  return out as Extract<ReviewResult, { kind: Q['kind'] }>;
}
