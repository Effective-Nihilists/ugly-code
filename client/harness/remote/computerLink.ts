import { previewHost } from './previewHost';
import { readPreviewFile } from '../index/previewFile';
import { sessionWrittenPaths } from '../../../shared/harness/turnWrites';
import type { UsageLimits } from '../../../shared/harness/usageLimits';
import { join } from 'node:path';
import {
  findSubagentDir,
  findSubagent,
  readSubagentItems,
} from '../index/subagentHistory';
import { rolloutOf } from '../index/codexSubagents';
import { CODEX_ROLLOUT } from '../index/codexRolloutItems';
import { attachDesktopFile, uploadChunk } from '../index/chatUploads';
// The computer link inside the harness-index task: this desktop's identity, the
// relay connection, and the remote host over the per-session proxy tasks. Phone
// access is OFF until the user switches it on (~/.ugly-code/remote.json). It runs
// only with the session token Studio gives a task started with an `origin` param,
// only toward production or a local dev server, and only after the server says the
// token belongs to the account this computer is linked to (checked again on every
// reconnect and every 5 minutes; a rejected token or another account stops it).
// While it is on, anyone signed in to that account can use this computer's sessions
// from a browser: there is no per-phone pairing.
import {
  readGeneratedImage,
  readChatPreview,
} from '../index/readGeneratedImage';
import { queueStore } from '../proxy/queueStore';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir, hostname, platform } from 'node:os';
import { getSessionMessages } from '@anthropic-ai/claude-agent-sdk';
import { native, taskEntryUrl } from 'ugly-app/native';
import type { ForkRecord } from '../../../shared/harness/forks';
import { resolveInCwd } from '../../../shared/harness/paths';
import { turnWritePaths } from '../../../shared/harness/turnWrites';
import {
  relayOriginAllowed,
  type AwayReason,
  type ComputerHealth,
  type RemoteSessionRow,
} from '../../../shared/harness/remote';
import {
  ProxyEventSchema,
  ProxySnapshotSchema,
  StatusSchema,
} from '../../../shared/harness/schemas';
import type {
  AgentRow,
  ChatItem,
  HarnessKind,
  ProxyState,
  SessionRow,
} from '../../../shared/harness/types';
import { collectAssetsFrom } from '../assets/sessionAssets';
import { codexHistory } from '../index/codexHistory';
import { itemsFromHistory } from '../claude/adapter';
import { changedSinceFirstSnapshot } from '../git/turnSnapshots';
import { detectClaudeCli } from '../../studio/agent/claudeCliDetect';
import { detectCodexCli } from '../../studio/agent/codexCliDetect';
import {
  CLAUDE_NOT_FOUND,
  findOrStartClaudeInstall,
} from '../../studio/agent/claudeCliInstall';
import { commitFiles } from '../../studio/panels/gitCommit';
import {
  handleCommits,
  handleDiff,
  handleRepos,
  handleTurns,
} from '../git/changesQueries';
import {
  aiEdit,
  aiInsert,
  aiRemove,
  nodeWriteFs,
} from '../index/aiCommentWrite';
import type { WorkReader } from '../index/sessionWorkQueries';
import { scanAiComments } from '../index/aiCommentScan';
import { insertedRecord } from '../index/aiInserted';
import { mainFolderOf } from '../ui/compareModel';
import {
  applyLive,
  forkDoneRows,
  rowRepo,
  unreadCompletion,
} from '../ui/homeModel';
import type { SeenState } from '../ui/sessionMarks';
import { listTree } from '../native/listTree';
import {
  nativeCodeFs,
  readCodeFile,
  type CodeFs,
} from '../native/readCodeFile';
import {
  findLiveCodexTaskIn,
  versionedProxyTasks,
  reservedProxySessions,
  openProxy,
  proxyTaskId,
  sessionIdFromNew,
} from '../proxy/proxyClient';
import { STATUS_TIMEOUT_MS, withTimeout } from '../proxy/withTimeout';
import { z } from 'zod';
import {
  loadOrCreateComputer,
  renameComputer,
  renewComputerId,
  type Computer,
  type ComputerFs,
} from './computerIdentity';
import { createRelayLink, nodeWsFactory, type RelayLink } from './relayLink';
import {
  BOOT_TASK_ID,
  OLD_STUDIO,
  nativeBoot,
  syncBoot,
  type BootNative,
} from './bootRegistration';
import type { ForkBackend } from './hostForks';
import { sessionHistory } from '../claude/sessionHistory';
import { snapshotRunning } from '../forks/sessionBusy';
import {
  checkClaudeSignIn,
  createHealthCache,
  runMachineChecks,
  timeZone,
  type RunCommand,
} from './machineChecks';
import {
  createRemoteHost,
  type HostShelf,
  type HostTasks,
  type HostWorkspace,
  type RemoteHost,
} from './remoteHost';
import {
  checkAccount,
  createRemoteSettings,
  phoneAccessSettings,
  wantsBoot,
  type RemoteSettings,
} from './remoteSettings';

const TICK_MS = 3000;
/** Re-check the token's account this often (and on every reconnect). */
const VERIFY_EVERY_MS = 5 * 60_000;
const MAX_ROWS = 60;
/** Studio gives a going-away call 1.5 s: the last heartbeat gets this much of it. */
const GOING_AWAY_BUDGET_MS = 1200;
/** A health command that has not finished by now reads as unknown. */
const CHECK_TIMEOUT_MS = 10_000;

/** One read-only command through UglyNative; code null when it could not run or hung. */
const runCommand: RunCommand = (cmd, args) =>
  new Promise((resolve) => {
    let out = '';
    let done = false;
    let proc: ReturnType<typeof native.process.spawn> | undefined;
    const finish = (code: number | null): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, out });
    };
    const timer = setTimeout(() => {
      try {
        proc?.kill();
      } catch {
        /* already gone */
      }
      finish(null);
    }, CHECK_TIMEOUT_MS);
    try {
      proc = native.process.spawn(cmd, args);
      proc.onStdout((c) => {
        if (out.length < 64 * 1024) out += c;
      });
      proc.onError(() => {
        finish(null);
      });
      proc.onExit((code) => {
        finish(code);
      });
    } catch {
      finish(null);
    }
  });

const BackgroundStatusSchema = z.object({
  openAtLogin: z.boolean(),
  backgroundMode: z.boolean(),
  version: z.string(),
});

/** Studio's login item, background mode and version; null on a Studio before 0.1.233. */
async function backgroundStatus(): Promise<z.infer<
  typeof BackgroundStatusSchema
> | null> {
  try {
    const r = BackgroundStatusSchema.safeParse(
      await native.background.status(),
    );
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

/** This computer's checks, Claude sign-in, time zone and Studio version (states only). */
async function collectHealth(home: string): Promise<ComputerHealth> {
  const bg = await backgroundStatus();
  const [checks, claude] = await Promise.all([
    runMachineChecks({
      platform: platform(),
      run: runCommand,
      background: () => Promise.resolve(bg),
    }),
    checkClaudeSignIn({ detect: () => detectClaudeCli(home), run: runCommand }),
  ]);
  return {
    checks,
    claude,
    tz: timeZone(),
    ...(bg !== null ? { studio: bg.version.slice(0, 40) } : {}),
  };
}

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
function random8(): string {
  const b = randomBytes(5);
  let bits = 0;
  let acc = 0;
  let out = '';
  for (const byte of b) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(acc >> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out;
}

const fs: ComputerFs = {
  readFile: (p) => readFile(p, 'utf8'),
  writeFile: (p, d) => writeFile(p, d, 'utf8'),
  rename: (a, b) => rename(a, b),
  mkdir: async (p) => {
    await mkdir(p, { recursive: true });
  },
};

export interface LiveStatus {
  agentRows?: AgentRow[];
  limits?: UsageLimits;
  updatePreview?: string;
  sessionId: string;
  state: ProxyState;
  pending: number;
  harness?: HarnessKind;
  /** Sub-agents running now; a background one keeps the session working. */
  agentNames?: string[];
  agents?: number;
  /** When its last turn ended (absent until one does). */
  turnStartedAt?: number;
  lastTurnEndedAt?: number;
  /** The proxy's folder (its task params): a new session has no index row yet. */
  cwd?: string;
}

/** A phone row's source title is cut to this. */
const SOURCE_TITLE_MAX = 120;
/** Finished forks listed on top of the newest rows (the reply must fit a frame). */
const MAX_DONE_EXTRA = 20;

/**
 * Index rows plus forks from the start (turn 0) that have no transcript yet: they are
 * on disk only as a record until their first message. Resolves to the rows and the ids
 * of those forks (they start as new sessions).
 */
export function withNewForks(
  rows: SessionRow[],
  records: ForkRecord[],
): { rows: SessionRow[]; fresh: Set<string> } {
  const byId = new Map(rows.map((r) => [r.sessionId, r]));
  const added = records
    .filter(
      (r) =>
        r.sourceTurn === 0 && r.status !== 'discarded' && !byId.has(r.forkId),
    )
    .map((r): SessionRow => {
      const sourceTitle = byId.get(r.sourceSessionId)?.title;
      return {
        sessionId: r.forkId,
        harness: r.harness,
        title: r.title,
        cwd: r.status === 'active' ? r.cwd : mainFolderOf(r),
        lastActive: r.createdAt,
        diskBytes: 0,
        status: 'not_running',
        fork: {
          sourceSessionId: r.sourceSessionId,
          rootSessionId: r.rootSessionId,
          status: r.status,
          createdAt: r.createdAt,
          repoRoot: r.repoRoot,
          ...(sourceTitle !== undefined ? { sourceTitle } : {}),
        },
      };
    });
  return {
    rows: added.length > 0 ? [...rows, ...added] : rows,
    fresh: new Set(added.map((r) => r.sessionId)),
  };
}

/**
 * Home rows for a phone: newest first, status from our own live proxies. A live
 * session with no index row yet (new, nothing sent) is listed as a new session,
 * so a phone that just started one can open it. Forks say what they came from, and
 * whether they finished unseen (Home's "Fork finished" rule); those and the session a
 * phone asks for by id (`include`) are listed even when they are not among the newest.
 */
export function remoteRows(
  rows: SessionRow[],
  live: LiveStatus[],
  max = MAX_ROWS,
  now = Date.now(),
  o: {
    seen?: SeenState | null;
    include?: string;
    /** Starred ids; absent (unknown) leaves `favorite` off the rows. */
    favorites?: ReadonlySet<string>;
  } = {},
): RemoteSessionRow[] {
  const byId = new Map(live.map((s) => [s.sessionId, s]));
  const indexed = new Set(rows.map((r) => r.sessionId));
  const fresh: SessionRow[] = live
    .filter(
      (s) =>
        !indexed.has(s.sessionId) &&
        s.cwd !== undefined &&
        s.cwd !== '' &&
        s.harness !== undefined,
    )
    .map((s) => ({
      sessionId: s.sessionId,
      harness: s.harness ?? 'claude',
      title: 'New session',
      cwd: s.cwd ?? '',
      lastActive: now,
      diskBytes: 0,
      status: 'idle',
    }));
  const all = [...rows, ...fresh]
    .filter((r) => /^[A-Za-z0-9_-]{1,80}$/.test(r.sessionId))
    .map((r) => applyLive(r, byId.get(r.sessionId)));
  const done = new Set(
    forkDoneRows(all, live, o.seen ?? null).map((r) => r.sessionId),
  );
  const sorted = all
    .map((r) => {
      // A new fork's last message is its source's: it is as recent as the fork itself.
      const made = r.fork?.createdAt;
      return made !== undefined && made > r.lastActive
        ? { ...r, lastActive: made }
        : r;
    })
    .sort((a, b) => b.lastActive - a.lastActive);
  // An old favorite is still listed: it takes a place before the cap cuts.
  const starred = (r: { sessionId: string }): boolean =>
    o.favorites?.has(r.sessionId) === true;
  const kept = new Set(
    [...sorted.filter(starred), ...sorted.filter((r) => !starred(r))].slice(
      0,
      max,
    ),
  );
  const older = sorted.filter((r) => !kept.has(r));
  return [
    ...sorted.filter((r) => kept.has(r)),
    ...older
      .filter((r) => r.status === 'needs_you' && r.sessionId !== o.include)
      .slice(0, MAX_DONE_EXTRA),
    ...older
      .filter((r) => done.has(r.sessionId) && r.sessionId !== o.include)
      .slice(0, MAX_DONE_EXTRA),
    ...older.filter((r) => r.sessionId === o.include),
  ].map((r) => {
    const s = byId.get(r.sessionId);
    const unreadAt = indexed.has(r.sessionId)
      ? unreadCompletion(r, s, o.seen ?? null)
      : undefined;
    const sourceTitle = r.fork?.sourceTitle?.slice(0, SOURCE_TITLE_MAX);
    return {
      sessionId: r.sessionId,
      title: r.title,
      repo: rowRepo(r),
      ...(s?.agentRows?.length ? { agentRows: s.agentRows } : {}),
      ...(r.agents ? { agents: r.agents, agentNames: r.agentNames } : {}),
      ...(r.turnStartedAt !== undefined
        ? { turnStartedAt: r.turnStartedAt }
        : {}),
      ...(r.turnDurationMs !== undefined
        ? { turnDurationMs: r.turnDurationMs }
        : {}),
      lastActive: r.lastActive,
      status: r.status,
      ...(unreadAt !== undefined ? { unreadAt } : {}),
      ...((unreadAt !== undefined || r.status === 'needs_you') &&
      s?.updatePreview
        ? { updatePreview: s.updatePreview }
        : {}),
      pending: s?.pending ?? 0,
      ...(s?.limits ? { limits: s.limits } : {}),
      harness: r.harness,
      ...(o.favorites !== undefined ? { favorite: starred(r) } : {}),
      ...(r.fork !== undefined
        ? {
            fork: {
              sourceSessionId: r.fork.sourceSessionId,
              rootSessionId: r.fork.rootSessionId,
              status: r.fork.status,
              ...(sourceTitle !== undefined ? { sourceTitle } : {}),
              ...(done.has(r.sessionId) ? { done: true } : {}),
            },
          }
        : {}),
    };
  });
}

/** A phone cannot wait out a Codex install: it is started from the computer. */
export const CODEX_NOT_FOUND_PHONE =
  'Codex was not found on this computer. Start this session on the computer once to set it up.';
/** The same for a new session started from a phone. */
export const CODEX_NOT_FOUND_NEW =
  'Codex was not found on this computer. Set it up there first.';
/** How long a phone's new Codex session waits for Codex to name its thread. */
export const CODEX_THREAD_WAIT_MS = 20_000;
const THREAD_POLL_MS = 250;

/** The task calls the host's session routing needs (UglyNative's by default). */
export interface TaskApi {
  enum(): Promise<{ id: string; status: string; params?: unknown }[]>;
  call(id: string, method: string, payload?: unknown): Promise<unknown>;
  listen(id: string, cb: (event: string, data: unknown) => void): () => void;
}

const FreshParamsSchema = z.object({ resume: z.literal(false) });
const CwdParamsSchema = z.object({ cwd: z.string() });

interface LiveTask {
  id: string;
  harness: HarnessKind;
  cwd?: string;
}

/**
 * The host's sessions over this computer's Claude and Codex proxy tasks. A phone
 * names a session by its id; a Codex session started from a page runs under the
 * task of that page's id (`harness:codex:<pageId>`) and reports its real thread id
 * in `status.sessionId`, so every call goes through a sessionId -> task id map
 * refreshed from the running tasks, else the index row's harness.
 */
export function createHostTasks(o: {
  origin: string | undefined;
  listSessionRows(live: string[]): Promise<SessionRow[]>;
  /** Fork records: a fork from the start has no index row before its first message. */
  forkRecords?: () => Promise<ForkRecord[]>;
  task?: TaskApi;
  findClaude?: typeof findOrStartClaudeInstall;
  findCodex?: () => Promise<string | null>;
  open?: (p: Parameters<typeof openProxy>[0]) => Promise<unknown>;
  /** A new session's page id (tests swap it). */
  newId?: () => string;
  /** Waits between thread polls (tests swap it). */
  sleep?: (ms: number) => Promise<void>;
  threadWaitMs?: number;
}): HostTasks & {
  /**
   * Start a new Codex session from a phone under a fresh page id; resolves to its
   * thread id once Codex names it (else the page id, which the phone moves off when
   * the snapshot names the thread).
   */
  startNewCodex(cwd: string): Promise<{ sessionId: string }>;
  reservedSessions(): Promise<Set<string>>;
  liveStatuses(): Promise<LiveStatus[]>;
  harnessOf(sessionId: string): HarnessKind | undefined;
  /** The index rows; reading them also teaches the routing each session's harness. */
  listRows(live: string[]): Promise<SessionRow[]>;
} {
  const task: TaskApi = o.task ?? {
    enum: () => versionedProxyTasks(o.origin),
    call: (id, method, payload) => native.task.call(id, method, payload),
    listen: (id, cb) => native.task.listen(id, cb),
  };
  const findClaude = o.findClaude ?? findOrStartClaudeInstall;
  const findCodex = o.findCodex ?? detectCodexCli;
  const open = o.open ?? openProxy;
  const newId = o.newId ?? sessionIdFromNew;
  const sleep =
    o.sleep ??
    ((ms: number) =>
      new Promise<void>((r) => {
        setTimeout(r, ms);
      }));
  /** sessionId -> its running task, from the last scan. */
  let taskOf = new Map<string, LiveTask>();
  /** A new Codex session's page id -> its task, once the task names the thread. */
  let pageTask = new Map<string, LiveTask>();
  /** sessionId -> harness from the index rows (sessions that are not running). */
  const rowHarness = new Map<string, HarnessKind>();

  const scan = async (): Promise<Map<string, LiveTask>> => {
    const running = (await withTimeout(task.enum(), 5000)).filter(
      (t) => t.status === 'running' && t.id.startsWith('harness:'),
    );
    const direct = new Map<string, LiveTask>();
    const pages = new Map<string, LiveTask>();
    const fresh: (LiveTask & { sessionId: string })[] = [];
    await Promise.all(
      running.map(async (t) => {
        const harness: HarnessKind | null = t.id.startsWith('harness:claude:')
          ? 'claude'
          : t.id.startsWith('harness:codex:')
            ? 'codex'
            : null;
        if (harness === null) return;
        const fromId = t.id.slice(`harness:${harness}:`.length);
        const p = CwdParamsSchema.safeParse(t.params);
        const lt: LiveTask = {
          id: t.id,
          harness,
          ...(p.success ? { cwd: p.data.cwd } : {}),
        };
        if (
          harness === 'claude' ||
          !FreshParamsSchema.safeParse(t.params).success
        ) {
          direct.set(fromId, lt);
          return;
        }
        // A new Codex session's task keeps the page's id; its status names the thread.
        let sessionId = fromId;
        try {
          const r = StatusSchema.safeParse(
            await withTimeout(task.call(t.id, 'status'), STATUS_TIMEOUT_MS),
          );
          if (r.success && r.data.sessionId !== undefined)
            sessionId = r.data.sessionId;
        } catch {
          /* still starting: known by its page id this round */
        }
        if (sessionId !== fromId) pages.set(fromId, lt);
        fresh.push({ ...lt, sessionId });
      }),
    );
    // A task named by the thread id wins over a page-id task on the same thread.
    for (const f of fresh)
      if (!direct.has(f.sessionId)) {
        const { sessionId, ...lt } = f;
        direct.set(sessionId, lt);
      }
    taskOf = direct;
    pageTask = pages;
    return direct;
  };

  const harnessOf = (sessionId: string): HarnessKind | undefined =>
    taskOf.get(sessionId)?.harness ?? rowHarness.get(sessionId);
  // A phone still on a new Codex session's page id reaches its task until it moves.
  const taskIdOf = (sessionId: string): string =>
    taskOf.get(sessionId)?.id ??
    pageTask.get(sessionId)?.id ??
    proxyTaskId(rowHarness.get(sessionId) ?? 'claude', sessionId);

  /** Forks from the start with no transcript yet, as of the last listing. */
  let newForks = new Set<string>();

  const listRows = async (live: string[]): Promise<SessionRow[]> => {
    const [indexed, records] = await Promise.all([
      o.listSessionRows(live),
      (o.forkRecords?.() ?? Promise.resolve([])).catch((e: unknown) => {
        // Unreadable fork records must never hide the session list.
        console.warn('remote: reading fork records failed', e);
        return [];
      }),
    ]);
    const { rows, fresh } = withNewForks(indexed, records);
    newForks = fresh;
    for (const r of rows) rowHarness.set(r.sessionId, r.harness);
    return rows;
  };

  const origin =
    o.origin !== undefined && relayOriginAllowed(o.origin)
      ? { origin: o.origin }
      : {};

  return {
    reservedSessions: reservedProxySessions,
    liveSessions: async () => [...(await scan()).keys()],
    call: (sessionId, method, payload) =>
      task.call(taskIdOf(sessionId), method, payload),
    listen: (sessionId, cb) =>
      task.listen(taskIdOf(sessionId), (event, data) => {
        if (event !== 'proxy') return;
        const r = ProxyEventSchema.safeParse(data);
        if (r.success) cb(r.data);
      }),
    harnessOf,
    async start(sessionId) {
      const row = (await listRows([])).find((r) => r.sessionId === sessionId);
      if (!row || row.cwd === '')
        throw new Error('That session is not on this computer.');
      if (row.harness === 'codex') {
        // Installing Codex is the computer's to do: fail at once, never wait it out.
        const cliPath = await findCodex();
        if (cliPath === null) throw new Error(CODEX_NOT_FOUND_PHONE);
        // The thread may run under a new session's page-id task (open reuses it): one
        // that cannot say which thread it runs fails this start, never a second app-server.
        const live = await findLiveCodexTaskIn(
          o.task ?? {
            ...task,
            enum: () => versionedProxyTasks(o.origin, { threadId: sessionId }),
          },
          sessionId,
          sleep,
        );
        if (live !== null)
          taskOf.set(sessionId, { id: live, harness: 'codex', cwd: row.cwd });
        await open({
          sessionId,
          cwd: row.cwd,
          resume: true,
          harness: 'codex',
          cliPath,
          ...origin,
        });
        return;
      }
      // No Claude Code at all: Studio installs in the background; the phone
      // cannot wait that out, so this start fails saying to try again.
      const found = await findClaude(row.cwd);
      const claudePath = found.path;
      if (claudePath === null)
        throw new Error(found.failure ?? CLAUDE_NOT_FOUND);
      await open({
        sessionId,
        cwd: row.cwd,
        // A fork from the start has nothing to resume before its first message.
        resume: !newForks.has(sessionId),
        cliPath: claudePath,
        ...origin,
      });
    },
    async startNewCodex(cwd) {
      // Installing Codex is the computer's to do: fail at once, never wait it out.
      const cliPath = await findCodex();
      if (cliPath === null) throw new Error(CODEX_NOT_FOUND_NEW);
      const pageId = newId();
      await open({
        sessionId: pageId,
        cwd,
        resume: false,
        harness: 'codex',
        cliPath,
        ...origin,
      });
      const id = proxyTaskId('codex', pageId);
      const until = Date.now() + (o.threadWaitMs ?? CODEX_THREAD_WAIT_MS);
      for (;;) {
        try {
          const r = StatusSchema.safeParse(
            await withTimeout(task.call(id, 'status'), STATUS_TIMEOUT_MS),
          );
          const thread = r.success ? r.data.sessionId : undefined;
          if (
            thread !== undefined &&
            thread !== pageId &&
            /^[A-Za-z0-9_-]{1,80}$/.test(thread)
          ) {
            pageTask.set(pageId, { id, harness: 'codex', cwd });
            taskOf.set(thread, { id, harness: 'codex', cwd });
            return { sessionId: thread };
          }
        } catch {
          /* still starting */
        }
        if (Date.now() >= until) return { sessionId: pageId };
        await sleep(THREAD_POLL_MS);
      }
    },
    async liveStatuses() {
      const live = await scan();
      const all = await Promise.all(
        [...live].map(async ([sessionId, t]): Promise<LiveStatus | null> => {
          try {
            const r = StatusSchema.safeParse(
              await withTimeout(task.call(t.id, 'status'), STATUS_TIMEOUT_MS),
            );
            return r.success
              ? {
                  sessionId,
                  state: r.data.state,
                  ...(r.data.limits ? { limits: r.data.limits } : {}),
                  pending: r.data.pending,
                  ...(r.data.updatePreview
                    ? { updatePreview: r.data.updatePreview }
                    : {}),
                  harness: t.harness,
                  ...(r.data.agentRows ? { agentRows: r.data.agentRows } : {}),
                  ...(r.data.agentNames
                    ? { agentNames: r.data.agentNames }
                    : {}),
                  ...(r.data.agents !== undefined
                    ? { agents: r.data.agents }
                    : {}),
                  ...(r.data.turnStartedAt !== undefined
                    ? { turnStartedAt: r.data.turnStartedAt }
                    : {}),
                  ...(r.data.lastTurnEndedAt !== undefined
                    ? { lastTurnEndedAt: r.data.lastTurnEndedAt }
                    : {}),
                  ...(t.cwd !== undefined ? { cwd: t.cwd } : {}),
                }
              : null;
          } catch {
            return null;
          }
        }),
      );
      return all.filter((x): x is LiveStatus => x !== null);
    },
    listRows,
  };
}

/** A task handler's `{ error }` reply becomes a thrown error. */
function orThrow<T>(r: T | { error: string }): T {
  if (typeof r === 'object' && r !== null && 'error' in r)
    throw new Error(r.error);
  return r;
}

let sharedWriteFs: ReturnType<typeof nodeWriteFs> | undefined;
function writeFs(): ReturnType<typeof nodeWriteFs> {
  sharedWriteFs ??= nodeWriteFs();
  return sharedWriteFs;
}

/** A narrow write that throws (disk error) still answers the phone with its message. */
function writeErr(e: unknown): { ok: false; error: string } {
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

/**
 * The phone's view of this computer's folders and git, over the same handlers the
 * desktop page calls through this task (folder picker, Changes queries, the Changes
 * view's commit, the Code view's file reads).
 */
export function createHostWorkspace(o: {
  origin: string | undefined;
  listSessionRows(live: string[]): Promise<SessionRow[]>;
  tasks: Pick<HostTasks, 'liveSessions' | 'call'> & {
    reservedSessions?: () => Promise<Set<string>>;
    /** A new Codex session (createHostTasks's); absent: a phone can start Claude only. */
    startNewCodex?: (cwd: string) => Promise<{ sessionId: string }>;
  };
  folders: HostWorkspace['folders'];
  /** Everything a session changed (absent: only what its chat shows). */
  sessionWork?: WorkReader;
  codexPaths?: (sessionId: string) => Promise<string[]>;
  fs?: CodeFs;
  /** The session transcript (tests swap it). */
  loadHistory?: typeof getSessionMessages;
  /** Files changed since the session's first snapshot (tests swap it). */
  changedSince?: typeof changedSinceFirstSnapshot;
}): HostWorkspace {
  const fs = o.fs ?? nativeCodeFs;
  const loadHistory =
    o.loadHistory ?? ((id: string, dir: string) => sessionHistory(id, dir));
  const changedSince = o.changedSince ?? changedSinceFirstSnapshot;
  /** The live proxy's snapshot, or null when it is not running or answers badly. */
  const liveSnapshot = async (sessionId: string) => {
    if (!(await o.tasks.liveSessions()).includes(sessionId)) return null;
    const r = ProxySnapshotSchema.safeParse(
      await o.tasks.call(sessionId, 'attach'),
    );
    return r.success ? r.data : null;
  };
  /** The session's chat items: the live proxy's, else the transcript's; null when unknown. */
  const sessionItems = async (
    sessionId: string,
    cwd: string,
  ): Promise<ChatItem[] | null> => {
    const snap = await liveSnapshot(sessionId);
    if (snap !== null) return snap.items;
    try {
      const msgs = await loadHistory(sessionId, cwd);
      if (msgs.length === 0) return null;
      return itemsFromHistory(msgs, cwd).items;
    } catch {
      return null;
    }
  };
  return {
    async agentHistory(sessionId, toolUseId, agentId) {
      // Resolve only within the indexed session. Never take a path from a phone.
      const row = (await o.listSessionRows([])).find(
        (r) => r.sessionId === sessionId,
      );
      const empty = { items: [], more: false };
      if (!row?.cwd) return empty;
      if (row.harness === 'codex') {
        if (!agentId || !/^[0-9a-f-]{8,64}$/i.test(agentId)) return empty;
        const paths = await o.codexPaths?.(sessionId);
        const path = paths && rolloutOf(paths.slice(1), agentId);
        if (!path) return empty;
        const h = await readSubagentItems(path, CODEX_ROLLOUT);
        return { items: h.items, more: h.omitted > 0 };
      }
      const custom = process.env.CLAUDE_CONFIG_DIR?.trim();
      const root =
        custom !== undefined && custom !== ''
          ? custom
          : join(homedir(), '.claude');
      const dir = await findSubagentDir(root, row.cwd, sessionId);
      const meta = dir && (await findSubagent(dir, toolUseId, agentId));
      if (!meta) return empty;
      const h = await readSubagentItems(meta.path);
      return { items: h.items, more: h.omitted > 0 };
    },
    async history(sessionId) {
      const row = (await o.listSessionRows([])).find(
        (r) => r.sessionId === sessionId,
      );
      if (!row?.cwd) return null;
      const { harness, cwd } = row;
      let chat;
      if (harness === 'codex') {
        const path = (await o.codexPaths?.(sessionId))?.[0];
        if (!path) return null;
        chat = await codexHistory(path);
      } else chat = itemsFromHistory(await loadHistory(sessionId, cwd), cwd);
      if (!chat.items.length) return null;
      return {
        ...chat,
        sessionId,
        cwd,
        harness,
        state: 'idle',
        pending: [],
        streamingText: '',
        usage: {},
        slashCommands: [],
        model: '',
        queued: queueStore(homedir(), harness).read(sessionId),
      };
    },
    async sessionCwd(sessionId) {
      const row = (await o.listSessionRows([])).find(
        (r) => r.sessionId === sessionId,
      );
      if (row !== undefined && row.cwd !== '') return row.cwd;
      // A new session is on disk only after its first message: ask its proxy.
      const snap = await liveSnapshot(sessionId);
      return snap !== null && snap.cwd !== '' ? snap.cwd : null;
    },
    async sessionRunning(sessionId) {
      if ((await o.tasks.reservedSessions?.())?.has(sessionId)) return true;
      if (!(await o.tasks.liveSessions()).includes(sessionId)) return false;
      // A proxy that does not answer cleanly might be mid-turn: refuse, never race it.
      return snapshotRunning(o.tasks, sessionId);
    },
    folders: o.folders,
    async newSession(cwd, harness = 'claude') {
      if (harness === 'codex') {
        if (o.tasks.startNewCodex === undefined)
          throw new Error(CODEX_NOT_FOUND_NEW);
        const r = await o.tasks.startNewCodex(cwd);
        return { sessionId: r.sessionId, harness: 'codex' };
      }
      const sessionId = sessionIdFromNew();
      // No Claude Code at all: Studio installs in the background; the phone
      // cannot wait that out, so this start fails saying to try again.
      const found = await findOrStartClaudeInstall(cwd);
      const claudePath = found.path;
      if (claudePath === null)
        throw new Error(found.failure ?? CLAUDE_NOT_FOUND);
      await openProxy({
        sessionId,
        cwd,
        resume: false,
        cliPath: claudePath,
        ...(o.origin !== undefined && relayOriginAllowed(o.origin)
          ? { origin: o.origin }
          : {}),
      });
      return { sessionId };
    },
    async turns(cwd, sessionId) {
      return orThrow(await handleTurns({ cwd, sessionId }));
    },
    async diff(root, sessionId, scope, sessionCwd) {
      const r = orThrow(
        await handleDiff(
          { cwd: root, sessionId, scope, sessionCwd },
          o.sessionWork,
        ),
      );
      return {
        diff: r.diff,
        truncated: r.truncated === true,
        committed: r.committed ?? [],
      };
    },
    async commits(root) {
      return orThrow(await handleCommits({ cwd: root }));
    },
    async repos(cwd, paths, sessionId) {
      return orThrow(
        await handleRepos({ cwd, paths, sessionId }, o.sessionWork),
      );
    },
    ...(o.sessionWork !== undefined ? { sessionWork: o.sessionWork } : {}),
    commit: (root, paths, message) =>
      commitFiles(root, paths, message, { exact: true }),
    tree: (dir) => listTree(fs, dir),
    attachDesktopFile,
    uploadChunk,
    generatedImage: readGeneratedImage,
    previewFile(sessionId, cwd, part) {
      return readPreviewFile(sessionId, cwd, part, async () =>
        sessionWrittenPaths(
          (
            (await liveSnapshot(sessionId))?.items ??
            (await this.history?.(sessionId))?.items ??
            []
          ).filter((item) => item.kind === 'tool' && item.status === 'done'),
          cwd,
        ),
      );
    },
    async chatPreview(sessionId, path, cwd, offset) {
      return readChatPreview(
        path,
        cwd,
        offset,
        async () =>
          (await liveSnapshot(sessionId))?.items ??
          (await this.history?.(sessionId))?.items ??
          [],
      );
    },
    readFile: (path, cwd) => readCodeFile(fs, path, cwd),
    ai: {
      // The same list the desktop builds (useSessionAssets): tool and turn-row paths resolved
      // against the session folder, plus files changed since the first snapshot.
      async agentPaths(sessionId, cwd) {
        const items = await sessionItems(sessionId, cwd);
        // No transcript: nothing says which files are the agent's, so fail closed.
        if (items === null) return null;
        const absolute = items.map((it) =>
          it.kind === 'tool' || it.kind === 'turnEnd'
            ? { ...it, paths: it.paths.map((p) => resolveInCwd(p, cwd)) }
            : it,
        );
        const changes = await changedSince(cwd, sessionId).catch(() => null);
        return collectAssetsFrom(
          absolute,
          changes?.entries ?? [],
          changes?.root ?? cwd,
        ).map((a) => a.path);
      },
      // Each turn's own written files: the scan credits a turn with no snapshot by these.
      async turnPaths(sessionId, cwd) {
        const items = await sessionItems(sessionId, cwd);
        return items === null ? [] : turnWritePaths(items, cwd);
      },
      scan: (r) => scanAiComments(r, insertedRecord),
      insert: (r) => aiInsert(writeFs(), r, insertedRecord).catch(writeErr),
      edit: (r) => aiEdit(writeFs(), r, insertedRecord).catch(writeErr),
      remove: (r) => aiRemove(writeFs(), r).catch(writeErr),
    },
  };
}

export interface LinkStatus {
  enabled: boolean;
  reason?: string;
  /** The token was rejected: a fresh index task gets a fresh one from Studio. */
  signedOut?: boolean;
  origin?: string;
  connected: boolean;
  registered: boolean;
  error?: string;
  watching: number;
  /** The index task is a Studio boot task: the link runs at login, with no window open. */
  alwaysOn: boolean;
  /** The user answered "keep it running at login" once; do not ask again. */
  askedAlwaysOn: boolean;
  /** Why "always on" could not be set (an older Studio, a host error). */
  alwaysOnError?: string;
}

export interface ComputerLinkHandle {
  computer(): Promise<Computer>;
  rename(name: string): Promise<Computer>;
  /**
   * Phone access on or off. `alwaysOn` is the user's answer to "keep it running
   * at login" (saved, and asked only once); off also forgets the boot task.
   */
  setEnabled(on: boolean, alwaysOn?: boolean): Promise<LinkStatus>;
  status(): LinkStatus;
  /** Run the machine checks now (the desktop checklist); the heartbeat gets them too. */
  machineChecks(): Promise<ComputerHealth>;
  /** Studio is quitting, updating, shutting down, sleeping or signed out: tell the server. Never throws. */
  goingAway(reason: AwayReason): Promise<void>;
}

const WhoAmISchema = z.object({
  buildId: z.string().optional(),
  userId: z.string().min(1),
});

/** One last away heartbeat, given at most `budgetMs`. Never throws. */
export async function awayWithin(
  h: Pick<RemoteHost, 'goingAway'> | null,
  reason: AwayReason,
  budgetMs: number,
): Promise<void> {
  if (h === null) return;
  let budgetTimer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    h.goingAway(reason).catch(() => undefined),
    new Promise<void>((resolve) => {
      budgetTimer = setTimeout(resolve, budgetMs);
    }),
  ]);
  clearTimeout(budgetTimer);
}

export function startComputerLink(o: {
  origin: string | undefined;
  token: string | undefined;
  listSessionRows(live: string[]): Promise<SessionRow[]>;
  /** The task's folder picker service (the desktop's New session uses the same one). */
  folders: HostWorkspace['folders'];
  /** Everything a session changed, from its transcripts and git. */
  sessionWork?: WorkReader;
  codexPaths?: (sessionId: string) => Promise<string[]>;
  /** Studio's boot-task calls (tests pass a fake). */
  boot?: BootNative;
  /** Ids of the active forks, for "A fork finished" pushes. */
  forkIds?: () => Promise<Set<string>>;
  /** When each session was last marked seen. */
  seenTimes?: () => Promise<Readonly<Record<string, number>>>;
  /** The task's fork service, for forks from a phone. */
  forks?: ForkBackend;
  /** This computer's favorites and session names, for phones. */
  shelf?: HostShelf;
}): ComputerLinkHandle {
  const home = homedir();
  const boot = o.boot ?? nativeBoot();
  let current: Computer | null = null;
  const computerP = loadOrCreateComputer(fs, home, hostname(), random8).then(
    (c) => {
      current = c;
      return c;
    },
  );
  const settingsP: Promise<RemoteSettings> = createRemoteSettings(fs, home);
  const healthCache = createHealthCache({
    collect: () => collectHealth(home),
    now: () => Date.now(),
  });

  let host: RemoteHost | null = null;
  let link: RelayLink | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopReason: string | undefined;
  let signedOut = false;
  /** The user just switched phone access on: link the computer to whoever is signed in. */
  let claim = false;
  let lastVerify = 0;
  let verifying = false;
  /** Studio confirmed the index task is a boot task (not just the saved answer). */
  let bootOn = false;
  let alwaysOnError: string | undefined;
  /** Loaded settings, for the synchronous status. */
  let settingsNow: RemoteSettings | null = null;
  /** Register or forget the boot task; remember why it failed for the status. */
  const applyBoot = async (want: boolean): Promise<void> => {
    const r = await syncBoot(boot, want);
    bootOn = want && r.boot;
    alwaysOnError = want ? r.error : undefined;
    if (r.error !== undefined && r.error !== OLD_STUDIO && !want)
      console.warn('remote: forgetting the boot task failed:', r.error);
  };

  const missing = (): string | undefined => {
    if (o.origin === undefined || o.origin === '')
      return 'This copy of the index task was started without the app origin.';
    if (!relayOriginAllowed(o.origin))
      return 'Phone access only connects to code.ugly.bot or a local dev server.';
    if (o.token === undefined || o.token === '')
      return 'Ugly Studio did not give the task a sign-in token.';
    return undefined;
  };

  const forks = o.forks;
  const tasks = createHostTasks({
    origin: o.origin,
    listSessionRows: (live) => o.listSessionRows(live),
    ...(forks !== undefined ? { forkRecords: () => forks.records() } : {}),
  });

  const workspace = createHostWorkspace({
    origin: o.origin,
    listSessionRows: (live) => tasks.listRows(live),
    tasks,
    folders: o.folders,
    ...(o.codexPaths ? { codexPaths: o.codexPaths } : {}),
    ...(o.sessionWork !== undefined ? { sessionWork: o.sessionWork } : {}),
  });

  const previews = previewHost(
    async () => {
      if (
        !link ||
        !current ||
        o.origin !== 'https://code.ugly.bot' ||
        link.state() !== 'open'
      )
        throw new Error(
          'Website previews need a connected production desktop.',
        );
      return link.post('remotePreviewGrant', { computerId: current.id });
    },
    async (url) => {
      await native.system.openExternal({ url });
    },
  );
  workspace.previewSite = (owner, action) => previews.act(owner, action);
  const stop = (reason: string | undefined): void => {
    previews.close();
    stopReason = reason;
    if (timer !== null) clearInterval(timer);
    timer = null;
    host?.stop();
    host = null;
    link?.close();
    link = null;
  };

  /** Ask the server whose token this is; start serving, or stop. */
  const verify = async (l: RelayLink): Promise<void> => {
    if (verifying) return;
    verifying = true;
    try {
      const settings = await settingsP;
      const r = await checkAccount({
        async whoami() {
          const w = WhoAmISchema.safeParse(await l.post('remoteWhoAmI', {}));
          if (!w.success) throw new Error('malformed whoami reply');
          return w.data.userId;
        },
        settings,
        claim,
        renew: async () => {
          current = await renewComputerId(fs, home, hostname(), random8);
        },
      });
      if (link !== l) return; // switched off meanwhile
      if (r.ok === 'retry') return; // network trouble: the next reconnect or tick checks again
      lastVerify = Date.now();
      if (!r.ok) {
        signedOut = r.signedOut;
        stop(r.reason);
        return;
      }
      claim = false;
      if (host === null) {
        const c = current ?? (await computerP);
        // Only a request from a newer phone may move the boot link. Confirm
        // its build against the authenticated server before choosing an entry.
        let requestedUpdate: Promise<boolean> | undefined;
        host = createRemoteHost({
          async onNewClient(requested) {
            if (!bootOn || !o.origin || !relayOriginAllowed(o.origin))
              return false;
            const origin = o.origin;
            requestedUpdate ??= (async () => {
              const account = WhoAmISchema.parse(
                await l.post('remoteWhoAmI', {}),
              );
              if (
                link !== l ||
                account.buildId !== requested ||
                !(await boot.isBoot(BOOT_TASK_ID))
              )
                return false;
              const update = await native.task.updateBoot(
                BOOT_TASK_ID,
                taskEntryUrl(BOOT_TASK_ID, requested, origin),
              );
              return update.ok;
            })().catch((error: unknown) => {
              console.warn('remote: requested link upgrade failed', error);
              return false;
            });
            const updated = await requestedUpdate;
            if (!updated) requestedUpdate = undefined;
            return updated;
          },
          link: l,
          computer: () => current ?? c,
          tasks,
          workspace,
          async listRows(include) {
            const live = await tasks.liveStatuses();
            const [rows, seen, favorites] = await Promise.all([
              tasks.listRows(live.map((s) => s.sessionId)),
              (forks?.seen() ?? Promise.resolve(null)).catch((e: unknown) => {
                console.warn('remote: reading seen times failed', e);
                return null;
              }),
              o.shelf?.favorites().catch((e: unknown) => {
                console.warn('remote: reading favorites failed', e);
                return undefined;
              }),
            ]);
            return remoteRows(rows, live, MAX_ROWS, Date.now(), {
              seen,
              ...(include !== undefined ? { include } : {}),
              ...(favorites !== undefined
                ? { favorites: new Set(favorites) }
                : {}),
            });
          },
          ...(forks !== undefined ? { forks } : {}),
          health: () => healthCache.get(),
          ...(o.forkIds !== undefined ? { forkIds: o.forkIds } : {}),
          ...(o.seenTimes !== undefined ? { seenTimes: o.seenTimes } : {}),
          ...(o.shelf !== undefined ? { shelf: o.shelf } : {}),
          now: () => Date.now(),
        });
      }
      await host.register();
    } finally {
      verifying = false;
    }
  };

  const tick = async (l: RelayLink): Promise<void> => {
    if (link !== l) return;
    if (l.state() === 'open' && Date.now() - lastVerify > VERIFY_EVERY_MS)
      await verify(l);
    const h = host;
    if (h === null) return;
    // Our id belongs to another account (a reinstall elsewhere, a copied file): take a new one.
    if (/belongs to another account/i.test(h.status().error ?? '')) {
      current = await renewComputerId(fs, home, hostname(), random8);
      await h.register();
    }
    await h.tick();
  };

  const start = (): void => {
    if (link !== null) return;
    const why = missing();
    if (why !== undefined || o.origin === undefined || o.token === undefined) {
      stopReason = why;
      return;
    }
    stopReason = undefined;
    signedOut = false;
    lastVerify = 0;
    const l = createRelayLink({
      origin: o.origin,
      token: o.token,
      ws: nodeWsFactory(),
      onDisconnect: () => {
        previews.close();
      },
      fetch: globalThis.fetch.bind(globalThis),
    });
    link = l;
    // On every (re)connect: check the token's account before serving anything.
    l.onOpen(() => {
      void verify(l).catch((e: unknown) => {
        console.warn('remote: account check failed', e);
      });
    });
    timer = setInterval(() => {
      tick(l).catch((e: unknown) => {
        console.warn('remote: tick failed', e);
      });
    }, TICK_MS);
  };

  void settingsP
    .then(async (s) => {
      settingsNow = s;
      if (!s.get().enabled) {
        stopReason = 'Phone access is off.';
        return;
      }
      start();
      // Always on, but not a boot task (Studio was upgraded from a version without
      // boot tasks, or its record was lost): register again.
      if (!wantsBoot(s.get())) return;
      if (await boot.isBoot(BOOT_TASK_ID)) bootOn = true;
      else await applyBoot(true);
    })
    .catch((e: unknown) => {
      console.warn('remote: starting the computer link failed', e);
    });

  const status = (): LinkStatus => {
    const s = host?.status() ?? {
      connected: link?.state() === 'open',
      registered: false,
      watching: 0,
    };
    return {
      enabled: link !== null,
      alwaysOn: bootOn,
      askedAlwaysOn: settingsNow?.get().askedAlwaysOn === true,
      ...(alwaysOnError !== undefined ? { alwaysOnError } : {}),
      ...(stopReason !== undefined ? { reason: stopReason } : {}),
      ...(signedOut ? { signedOut: true } : {}),
      ...(o.origin !== undefined ? { origin: o.origin } : {}),
      ...s,
    };
  };

  return {
    computer: () => (current !== null ? Promise.resolve(current) : computerP),
    async rename(name) {
      const c = await renameComputer(fs, home, hostname(), random8, name);
      current = c;
      await host?.register();
      return c;
    },
    async setEnabled(on, alwaysOn) {
      const s = await settingsP;
      settingsNow = s;
      const next = await s.update((x) => phoneAccessSettings(x, on, alwaysOn));
      if (on) {
        claim = true;
        start();
      } else {
        // Tell the server first (bounded), so the offline sweep never reports a
        // computer the user switched off as down.
        await awayWithin(host, 'off', GOING_AWAY_BUDGET_MS);
        stop('Phone access is off.');
      }
      // Off forgets the boot task (the saved answer stays); Studio's login item
      // and tray stay as they are.
      await applyBoot(wantsBoot(next));
      return status();
    },
    status,
    machineChecks: () => healthCache.refresh(),
    goingAway: (reason) => awayWithin(host, reason, GOING_AWAY_BUDGET_MS),
  };
}
