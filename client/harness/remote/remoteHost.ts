import { githubAuth } from '../index/githubAuth';
import { remoteStarts } from './remoteUpgrade';
import { PreviewAction, ReadPart } from '../../../shared/harness/preview';
import taskBuilds from '../../../shared/TaskBuilds.json';
import { gitSearch } from '../index/gitSearch';
import { isGitRepo } from '../index/folderScan';
import { gitWorkspace } from '../index/gitWorkspace';
// The computer link's brain (runs in the harness-index task). It answers phone
// calls for this computer, forwards session calls to the session's own proxy task
// (the same task the desktop page talks to), streams that proxy's events to the
// relay while a phone holds a lease, and pushes a notification when a session has
// waited with nobody looking. All I/O is injected so it is tested with fakes.
import {
  ChunkRequest,
  pageTransfer,
} from '../../../shared/harness/historyPage';
import { outputChunk } from '../index/taskOutput';
import {
  SettingsRead,
  phoneSettings,
} from '../../../shared/harness/agentSettings';
import { z } from 'zod';
import { QueueEdit } from '../../../shared/harness/queueEdit';
import {
  AiListPayloadSchema,
  AiMessagePayloadSchema,
  AiPhoneEditSchema,
  AiPhoneInsertSchema,
  AiPhoneRemoveSchema,
  AnswerPayloadSchema,
  CommitPayloadSchema,
  CommitsPayloadSchema,
  DiffPayloadSchema,
  FindReposPayloadSchema,
  ListDirPayloadSchema,
  ListPayloadSchema,
  MAX_FRAME_BYTES,
  NewSessionPayloadSchema,
  PHONE_TEXT_MAX,
  PingPayloadSchema,
  REGISTER_EVERY_MS,
  ReadFilePayloadSchema,
  ReposPayloadSchema,
  RestoreRecoveryPayloadSchema,
  SendPayloadSchema,
  StartPayloadSchema,
  TreePayloadSchema,
  UndoPayloadSchema,
  jsonBytes,
  trimItem,
  trimPending,
  trimSnapshot,
  type AwayReason,
  type ComputerHealth,
  type RelayFrame,
  type RemoteSessionRow,
  type RemoteSnapshot,
} from '../../../shared/harness/remote';
import {
  ChatCursorSchema,
  ProxySnapshotSchema,
  RenameSessionPayloadSchema,
  SetFavoritePayloadSchema,
  MarkSeenPayloadSchema,
  StatusSchema,
} from '../../../shared/harness/schemas';
import { aiCommentsMessage } from '../../../shared/harness/aiCommentsMessage';
import type {
  AiComment,
  AiEditRequest,
  AiInsertRequest,
  AiRemoveRequest,
  AiScan,
  AiScanRequest,
  AiWriteResult,
} from '../../../shared/harness/aiCommentSchemas';
import type {
  HarnessKind,
  PendingApproval,
  ChatCursor,
  ProxyEvent,
  ProxySnapshot,
} from '../../../shared/harness/types';
import type {
  FindReposReply,
  PickerStartReply,
} from '../../../shared/harness/folderSchemas';
import { capDiff, committedIn, fitDiff } from '../git/changesQueries';
import { codeReview } from '../git/codeReview';
import { ReviewRequest } from '../../../shared/harness/codeReview';
import type { SessionWork } from '../index/sessionWork';
import { workReply } from '../index/sessionWorkQueries';
import { isInside } from '../../../shared/harness/paths';
import type { CommitInfo } from '../git/commitLog';
import type { DiffScope } from '../git/turnSnapshots';
import type { FolderListing } from '../index/folderScan';
import type { SessionReposInfo } from '../index/indexClient';
import { resolveInside, type Realpath } from '../native/containment';
import type { TreeEntry } from '../native/listTree';
import type { CodeFileResult } from '../native/readCodeFile';
import { createNotifyPolicy, type TurnPresence } from './notifyPolicy';
import { createHostForks, isForkMethod, type ForkBackend } from './hostForks';
import { timeZone, unknownHealth } from './machineChecks';
import type { LinkTransport } from './relayLink';
import type { Computer } from './computerIdentity';

const buildId = taskBuilds['harness-index'].id;

export interface HostTasks {
  /** Session ids with a running proxy task on this computer. */
  liveSessions(): Promise<string[]>;
  call(sessionId: string, method: string, payload?: unknown): Promise<unknown>;
  /** Proxy events of one session (task event `proxy`). */
  listen(sessionId: string, cb: (e: ProxyEvent) => void): () => void;
  /** Start (or reuse) the session's proxy, resuming its transcript. */
  start(sessionId: string): Promise<void>;
  /** The agent running a session (absent: Claude); names it in the push. */
  harnessOf?(sessionId: string): HarnessKind | undefined;
}

/**
 * The desktop's own folders and git, for a phone's new session, Changes and Code.
 * Every method takes paths the host already resolved from the session's own cwd;
 * the same code the desktop page calls does the work.
 */
export interface HostWorkspace {
  previewFile?(sessionId: string, cwd: string, part: unknown): Promise<unknown>;
  previewSite?(owner: string, action: PreviewAction): Promise<unknown>;
  attachDesktopFile?(
    sessionId: string,
    path: string,
  ): Promise<import('../../../shared/harness/chatFiles').ChatFile>;
  uploadChunk?(sessionId: string, part: unknown): Promise<{ offset: number }>;
  chatPreview?(
    sessionId: string,
    path: string,
    cwd: string,
    offset: number,
  ): Promise<{ data: string; size: number }>;
  generatedImage?(
    sessionId: string,
    name: string,
    offset: number,
  ): Promise<{ data: string; size: number }>;
  /** Read a saved conversation using only the index's own session records. */
  agentHistory?(
    sessionId: string,
    toolUseId: string,
    agentId?: string,
  ): Promise<{ items: ProxySnapshot['items']; more: boolean }>;
  history?(sessionId: string): Promise<ProxySnapshot | null>;
  /** The session's folder from this computer's own records (never from the phone). */
  sessionCwd(sessionId: string): Promise<string | null>;
  /** A turn is running, waiting on an answer, or queued (the desktop's canCommit rule). */
  sessionRunning(sessionId: string): Promise<boolean>;
  folders: {
    pickerStart(): Promise<PickerStartReply>;
    listDir(path: string): Promise<FolderListing>;
    findRepos(refresh?: boolean): Promise<FindReposReply>;
  };
  /** Starts `harness` (absent: Claude); a Codex session answers with its thread id. */
  newSession(
    cwd: string,
    harness?: HarnessKind,
  ): Promise<{ sessionId: string; harness?: HarnessKind }>;
  turns(cwd: string, sessionId: string): Promise<number[]>;
  diff(
    root: string,
    sessionId: string,
    scope: DiffScope,
    sessionCwd: string,
  ): Promise<{
    diff: string | null;
    truncated: boolean;
    committed?: string[];
  }>;
  commits(root: string): Promise<CommitInfo[]>;
  repos(
    cwd: string,
    paths: string[],
    sessionId: string,
  ): Promise<SessionReposInfo>;
  /** Everything the session changed; absent where no transcript can be read. */
  sessionWork?: (cwd: string, sessionId: string) => Promise<SessionWork>;
  commit(
    root: string,
    paths: string[],
    message: string,
  ): Promise<{ ok: boolean; out: string }>;
  tree(dir: string): Promise<TreeEntry[]>;
  readFile(path: string, cwd: string): Promise<CodeFileResult>;
  /** The @ai comment scan and the narrow writes (the same code the desktop page calls). */
  ai: {
    /** The session's files, built like the desktop's list (tool and turn-row paths from the live
     *  proxy or the transcript, resolved against `cwd`, plus files changed since the first
     *  snapshot); null when they cannot be learned, so the scan fails closed. */
    agentPaths(sessionId: string, cwd: string): Promise<string[] | null>;
    /** Files each turn wrote through its tools; the scan credits a turn with no snapshot by these. */
    turnPaths?(
      sessionId: string,
      cwd: string,
    ): Promise<{ turn: number; paths: string[] }[]>;
    scan(r: AiScanRequest): Promise<AiScan>;
    insert(r: AiInsertRequest): Promise<AiWriteResult>;
    edit(r: AiEditRequest): Promise<AiWriteResult>;
    remove(r: AiRemoveRequest): Promise<AiWriteResult>;
  };
}

/** What this computer keeps about its sessions beside their transcripts. */
export interface HostShelf {
  markSessionsSeen?(marks: { sessionId: string; at: number }[]): Promise<void>;
  /** Favorite session ids. */
  favorites(): Promise<string[]>;
  setFavorite(sessionId: string, favorite: boolean): Promise<void>;
  /** Resolves to the name as saved. */
  rename(sessionId: string, title: string): Promise<string>;
}

/** Computer methods beyond list and start: the New session folder picker, favorites and names. */
const PICKER_METHODS = new Set<string>([
  'setFavorite',
  'markSessionsSeen',
  'renameSession',
  'pickerStart',
  'listDir',
  'findRepos',
  'gitWorkspace',
  'gitSearch',
  'githubAuth',
  'gitFile',
  'newSession',
]);

/** Session methods answered from the session's folder: they work while it is not running. */
const WORKSPACE_METHODS = new Set<string>([
  'turns',
  'diff',
  'commits',
  'repos',
  'sessionWork',
  'sessionHistory',
  'agentHistory',
  'previewFile',
  'previewSite',
  'resolveChatFile',
  'codeReview',
  'commit',
  'tree',
  'readFile',
  'chatPreview',
  'generatedImage',
  'uploadChunk',
  'attachDesktopFile',
  'aiComments.list',
  'aiComments.insert',
  'aiComments.edit',
  'aiComments.remove',
  'aiComments.message',
]);

/** A scan a phone pages through or builds a message from stays this long. */
export const AI_SCAN_TTL_MS = 60_000;
/** Room left in a relayed frame for the reply's envelope around one page. */
const AI_PAGE_BUDGET = MAX_FRAME_BYTES - 4096;
/** A comment's body and raw lines are cut to this for the phone. */
const AI_BODY_MAX = 4000;
const AI_RAW_BYTES = 8 * 1024;
const OUTSIDE_FILE = 'That file is outside this session.';

export const FOREIGN_REPO = 'That repository is not part of this session.';
export const COMMIT_WHILE_RUNNING =
  'Wait for Claude to finish before committing.';

export const TOO_LARGE =
  'This is too large to show on the phone. Open it on the computer.';

/** A phone that stops pinging for this long stops getting events. */
export const LEASE_MS = 45_000;
/** Streaming text goes out at most this often (two a second per session keeps a few
 *  streaming sessions well under the relay's per-user event rate limit). */
export const STREAM_EVERY_MS = 500;
/** A heartbeat with this computer's health goes out this often while connected. */
export const HEARTBEAT_MS = 60_000;

const deliverySchema = z.object({
  delivered: z.number().nullable().optional(),
});
interface Lease {
  posted: number;
  failed: number;
  delivered: number | null;
  renewals: number;
  cursor?: ChatCursor;
  viewers: Map<string, number>;
  unlisten: () => void;
  streamText: string | null;
  streamTimer: ReturnType<typeof setTimeout> | null;
}

export interface RemoteHost {
  tick(): Promise<void>;
  /** Register (again) with the server, e.g. after a rename. */
  register(): Promise<void>;
  /**
   * One last heartbeat saying why this computer is leaving. Every reason but
   * `sleep` also stops the heartbeat (after a sleep, the next plain beat clears
   * it). Never throws.
   */
  goingAway(reason: AwayReason): Promise<void>;
  stop(): void;
  status(): {
    connected: boolean;
    registered: boolean;
    error?: string;
    watching: number;
  };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Events for the phone: long tool output and inputs cut, like a snapshot. */
function trimEvent(e: ProxyEvent): ProxyEvent {
  if (e.type === 'items')
    return { ...e, items: e.items.map((it) => trimItem(it).item) };
  if (e.type === 'pending')
    return { ...e, pending: oneTimeOnly(trimPending(e.pending).pending) };
  return e;
}

/** A phone can allow once, never "always": permanent rules are set at the desk. */
function oneTimeOnly(p: PendingApproval[]): PendingApproval[] {
  return p.map((a) => (a.canAlwaysAllow ? { ...a, canAlwaysAllow: false } : a));
}

/** One comment for the phone: bounded, so no single comment can exceed a frame. */
function clampComment(c: AiComment): AiComment & { clipped?: boolean } {
  const rawBytes = jsonBytes(c.rawLines);
  if (c.body.length <= AI_BODY_MAX && rawBytes <= AI_RAW_BYTES) return c;
  const rawLines: string[] = [];
  let used = 2;
  for (const l of c.rawLines) {
    const line = l.length > 1000 ? l.slice(0, 1000) : l;
    const b = jsonBytes(line) + 1;
    if (used + b > AI_RAW_BYTES) break;
    rawLines.push(line);
    used += b;
  }
  return {
    ...c,
    body: c.body.slice(0, AI_BODY_MAX),
    rawLines,
    clipped: true,
  };
}

export function createRemoteHost(o: {
  onNewClient?: (requested: string) => Promise<boolean>;
  link: LinkTransport;
  computer: () => Computer;
  tasks: HostTasks;
  workspace: HostWorkspace;
  /** `include`: a session the phone asked for by id, listed even when it is old. */
  listRows(include?: string): Promise<RemoteSessionRow[]>;
  /** This computer's health for the heartbeat (the link caches the checks). */
  health(): Promise<ComputerHealth>;
  /**
   * Ids of the active forks (the index task's fork records), for "A fork
   * finished" pushes. Absent: no fork pushes.
   */
  forkIds?: () => Promise<Set<string>>;
  /** This computer's fork service, for forks from a phone. */
  forks?: ForkBackend;
  /** When each session was last marked seen (compare counts as a view of a fork). */
  seenTimes?: () => Promise<Readonly<Record<string, number>>>;
  /** Favorites and session names, kept on this computer; absent: a phone cannot change them. */
  shelf?: HostShelf;
  /** Real paths for the containment checks (UglyNative's by default). */
  realpath?: Realpath;
  /** This run's id (sequence numbers restart with each run). */
  run?: string;
  now(): number;
  log?: (m: string) => void;
}): RemoteHost {
  const log =
    o.log ??
    ((m: string): void => {
      console.warn(m);
    });
  const savedTransfer = pageTransfer();
  const leases = new Map<string, Lease>();
  const seqs = new Map<string, number>();
  /** Events of one session leave in order. */
  const chains = new Map<string, Promise<void>>();
  const policy = createNotifyPolicy({ startedAt: o.now() });
  const run = o.run ?? globalThis.crypto.randomUUID();
  let registered = false;
  let lastRegister = 0;
  let error: string | undefined;
  let stopped = false;
  const resumeSession = remoteStarts(
    run,
    () => o.now(),
    () => stopped,
    (id) => o.tasks.start(id),
  );
  let lastBeat = 0;
  let beating = false;
  /** Set by goingAway for every reason but sleep. */
  let beatStopped = false;
  /** The health in the last beat: goingAway reuses it rather than run the checks again. */
  let lastHealth: ComputerHealth | null = null;
  /** Bumped by goingAway: a beat that was collecting health meanwhile is dropped,
   *  so a plain beat never lands after the away beat (and clears it). */
  let awayCount = 0;

  const register = async (): Promise<void> => {
    const c = o.computer();
    try {
      await o.link.post('remoteRegisterComputer', {
        computerId: c.id,
        name: c.name,
      });
      registered = true;
      lastRegister = o.now();
      error = undefined;
    } catch (e) {
      registered = false;
      error = errText(e);
      log(`remote: registering this computer failed: ${error}`);
    }
  };

  /** goingAway or stop ran (they can, while a beat awaits its health). */
  const halted = (): boolean => beatStopped || stopped;
  const heartbeat = async (): Promise<void> => {
    if (beating || halted()) return;
    beating = true;
    const startedAt = awayCount;
    try {
      const health = await o.health();
      if (halted() || awayCount !== startedAt) return;
      lastHealth = health;
      lastBeat = o.now();
      await o.link.post('remoteHeartbeat', {
        computerId: o.computer().id,
        health,
      });
    } catch (e) {
      log(`remote: heartbeat failed: ${errText(e)}`);
    } finally {
      beating = false;
    }
  };

  const reply = async (
    f: Extract<RelayFrame, { kind: 'call' }>,
    r: { ok: true; result: unknown } | { ok: false; error: string },
  ): Promise<void> => {
    const base = {
      computerId: f.computerId,
      callId: f.callId,
      viewerId: f.viewerId,
    };
    let input: Record<string, unknown> = r.ok
      ? { ...base, ok: true, result: r.result }
      : { ...base, ok: false, error: r.error.slice(0, 2000) };
    if (jsonBytes(input) > MAX_FRAME_BYTES) {
      log(`remote: the ${f.method} reply was too large to relay`);
      input = { ...base, ok: false, error: TOO_LARGE };
    }
    try {
      await o.link.post('remoteReply', input);
    } catch (e) {
      log(`remote: reply to ${f.method} failed: ${errText(e)}`);
    }
  };

  const sendEvent = (sessionId: string, event: ProxyEvent): void => {
    const seq = (seqs.get(sessionId) ?? 0) + 1;
    seqs.set(sessionId, seq);
    const input = {
      computerId: o.computer().id,
      sessionId,
      run,
      seq,
      event: trimEvent(event),
    };
    const lease = leases.get(sessionId);
    const prev = chains.get(sessionId) ?? Promise.resolve();
    const next = prev.then(async () => {
      if (jsonBytes(input) > MAX_FRAME_BYTES) {
        if (lease) lease.failed = seq;
        // Skipped: the phone sees the gap in seq and attaches again.
        log(`remote: an event for ${sessionId} was too large to relay`);
        return;
      }
      try {
        const result = deliverySchema.safeParse(
          await o.link.post('remoteEvent', input),
        );
        if (lease) {
          lease.posted = seq;
          lease.delivered = result.data?.delivered ?? null;
        }
      } catch (e) {
        if (lease) lease.failed = seq;
        log(`remote: event for ${sessionId} not relayed: ${errText(e)}`);
      }
    });
    chains.set(sessionId, next);
  };

  const flushStream = (sessionId: string, l: Lease): void => {
    if (l.streamText === null) return;
    const text = l.streamText;
    l.streamText = null;
    sendEvent(sessionId, { type: 'streaming', text });
  };

  const onProxyEvent = (sessionId: string, e: ProxyEvent): void => {
    const l = leases.get(sessionId);
    if (!l || e.type === 'subItems') return; // sub-agent messages stay on this computer
    if (e.cursor) l.cursor = e.cursor;
    if (e.type === 'streaming') {
      l.streamText = e.text;
      if (l.streamTimer !== null) return;
      flushStream(sessionId, l);
      l.streamTimer = setTimeout(function again() {
        l.streamTimer = null;
        if (l.streamText !== null) {
          flushStream(sessionId, l);
          l.streamTimer = setTimeout(again, STREAM_EVERY_MS);
        }
      }, STREAM_EVERY_MS);
      return;
    }
    flushStream(sessionId, l); // keep order: the text before what follows it
    sendEvent(sessionId, e);
  };

  const holdLease = (sessionId: string, viewerId: string): void => {
    let l = leases.get(sessionId);
    if (!l) {
      const lease: Lease = {
        posted: 0,
        failed: 0,
        delivered: null,
        renewals: 0,
        viewers: new Map(),
        unlisten: () => undefined,
        streamText: null,
        streamTimer: null,
      };
      leases.set(sessionId, lease);
      lease.unlisten = o.tasks.listen(sessionId, (e) => {
        onProxyEvent(sessionId, e);
      });
      l = lease;
    }
    l.viewers.set(viewerId, o.now() + LEASE_MS);
  };

  const dropLease = (sessionId: string, l: Lease): void => {
    l.unlisten();
    if (l.streamTimer !== null) clearTimeout(l.streamTimer);
    leases.delete(sessionId);
    // We stop observing the task. Mark a gap even if the next ping arrives
    // before another event, so a returning viewer requests a fresh snapshot.
    seqs.set(sessionId, (seqs.get(sessionId) ?? 0) + 1);
  };

  const notRunning = (): string =>
    `This session is not running on ${o.computer().name}.`;

  const ws = o.workspace;
  const hostForks =
    o.forks !== undefined
      ? createHostForks({
          forks: o.forks,
          tasks: o.tasks,
          sessionCwd: (id) => ws.sessionCwd(id),
          sessionRunning: (id) => ws.sessionRunning(id),
          readable: async (path, cwd) => (await inside(path, cwd)) !== null,
          now: () => o.now(),
        })
      : null;
  const inside = (path: string, cwd: string): Promise<string | null> =>
    o.realpath !== undefined
      ? resolveInside(path, cwd, o.realpath)
      : resolveInside(path, cwd);

  /** The session's repos, without any outside its folder (its shell may have worked there). */
  const sessionRepos = async (
    cwd: string,
    paths: string[],
    sessionId: string,
  ): Promise<SessionReposInfo> => {
    const r = await ws.repos(cwd, paths, sessionId);
    if (r.kind === 'single') return r;
    const ok = await Promise.all(r.repos.map((x) => inside(x.root, cwd)));
    return { ...r, repos: r.repos.filter((_, i) => ok[i] !== null) };
  };

  // Derive the project list on this computer. The phone cannot supply roots,
  // a transcript id or a working directory for discovery.
  const reviewContext = async (cwd: string, sessionId: string) => {
    const paths =
      (await ws.ai.agentPaths(sessionId, cwd).catch(() => null)) ?? [];
    const real = await Promise.all(paths.map((x) => inside(x, cwd)));
    const written = paths.filter((_, i) => real[i] !== null);
    const repos = await sessionRepos(cwd, written, sessionId);
    const roots =
      repos.kind === 'single' ? [repos.root] : repos.repos.map((r) => r.root);
    return { kind: 'projects' as const, cwd, sessionId, roots, written };
  };

  const projectsFor = async (
    context: Awaited<ReturnType<typeof reviewContext>>,
  ) => {
    const read = ws.sessionWork;
    if (!read) throw new Error('Session history is unavailable.');
    return codeReview(
      context,
      read,
      async (root) => (await inside(root, context.cwd)) !== null,
    );
  };

  /** Accept only repositories discovered by the computer for this session. */
  const checkRoot = async (
    cwd: string,
    root: string,
    sessionId: string,
  ): Promise<void> => {
    const context = await reviewContext(cwd, sessionId);
    if (context.roots.includes(root)) return;
    // Clean sibling repositories and linked worktrees need not occur in git status.
    if (ws.sessionWork && (await inside(root, cwd)) !== null) {
      const reply = await projectsFor(context);
      if (
        reply.kind === 'projects' &&
        reply.projects.some((p) => p.trees.some((t) => t.root === root))
      )
        return;
    }
    throw new Error(FOREIGN_REPO);
  };

  /** The last @ai scan per session (in memory: one desktop process). */
  const aiScans = new Map<
    string,
    { scanId: string; at: number; scan: AiScan }
  >();

  const freshScan = (sessionId: string, scanId?: string) => {
    const c = aiScans.get(sessionId);
    if (c === undefined || o.now() - c.at >= AI_SCAN_TTL_MS) return null;
    return scanId === undefined || scanId === c.scanId ? c : null;
  };

  const pruneScans = (): void => {
    const now = o.now();
    for (const [id, c] of aiScans)
      if (now - c.at >= AI_SCAN_TTL_MS) aiScans.delete(id);
  };

  const scanSession = async (sessionId: string, cwd: string) => {
    const agentPaths = await ws.ai.agentPaths(sessionId, cwd).catch(() => null);
    const turnPaths = await ws.ai.turnPaths?.(sessionId, cwd).catch(() => []);
    const scan = await ws.ai.scan({
      cwd,
      sessionId,
      agentPaths: agentPaths ?? [],
      ...(agentPaths === null ? { agentPathsUnknown: true as const } : {}),
      ...(turnPaths !== undefined && turnPaths.length > 0 ? { turnPaths } : {}),
    });
    pruneScans();
    const entry = {
      scanId: globalThis.crypto.randomUUID(),
      at: o.now(),
      scan,
    };
    aiScans.set(sessionId, entry);
    return entry;
  };

  const handleAi = async (
    f: Extract<RelayFrame, { kind: 'call' }>,
    sessionId: string,
    cwd: string,
  ): Promise<unknown> => {
    switch (f.method) {
      case 'aiComments.list': {
        const p = AiListPayloadSchema.safeParse(f.payload ?? {});
        if (!p.success) throw new Error('Bad aiComments.list request');
        // A page of an earlier scan, or a fresh scan from the start.
        const cached =
          p.data.scanId === undefined
            ? null
            : freshScan(sessionId, p.data.scanId);
        const entry = cached ?? (await scanSession(sessionId, cwd));
        const all = entry.scan.comments;
        const start = cached === null ? 0 : (p.data.cursor ?? 0);
        const page: AiComment[] = [];
        let bytes = 0;
        let i = start;
        for (; i < all.length; i++) {
          const c = clampComment(all[i]);
          const b = jsonBytes(c) + 1;
          if (page.length > 0 && bytes + b > AI_PAGE_BUDGET) break;
          page.push(c);
          bytes += b;
        }
        return {
          scanId: entry.scanId,
          comments: page,
          next: i < all.length ? i : null,
          truncated: entry.scan.truncated,
          timedOut: entry.scan.timedOut,
          errors: entry.scan.errors.slice(0, 10).map((e) => e.slice(0, 500)),
        };
      }
      case 'aiComments.message': {
        const p = AiMessagePayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad aiComments.message request');
        const entry =
          freshScan(sessionId) ?? (await scanSession(sessionId, cwd));
        const byKey = new Map(
          entry.scan.comments.map((c) => [`${c.absPath}\u0000${c.line}`, c]),
        );
        const picked: AiComment[] = [];
        for (const k of p.data.keys) {
          const c = byKey.get(`${k.absPath}\u0000${k.line}`);
          if (c !== undefined) picked.push(c);
        }
        return { text: aiCommentsMessage(picked, cwd).text };
      }
      case 'aiComments.insert': {
        const p = AiPhoneInsertSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad aiComments.insert request');
        if ((await inside(p.data.path, cwd)) === null)
          throw new Error(OUTSIDE_FILE);
        aiScans.delete(sessionId);
        return ws.ai.insert({ ...p.data, cwd });
      }
      case 'aiComments.edit': {
        const p = AiPhoneEditSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad aiComments.edit request');
        if ((await inside(p.data.path, cwd)) === null)
          throw new Error(OUTSIDE_FILE);
        aiScans.delete(sessionId);
        return ws.ai.edit({ ...p.data, cwd });
      }
      default: {
        const p = AiPhoneRemoveSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad aiComments.remove request');
        if ((await inside(p.data.path, cwd)) === null)
          throw new Error(OUTSIDE_FILE);
        aiScans.delete(sessionId);
        return ws.ai.remove({ ...p.data, cwd });
      }
    }
  };

  const handleWorkspace = async (
    f: Extract<RelayFrame, { kind: 'call' }>,
    sessionId: string,
  ): Promise<unknown> => {
    if (f.method === 'uploadChunk') {
      // Only the first chunk can create a file. Later chunks require its
      // existing private upload directory, avoiding a session scan per 30 KiB.
      const { offset } = z
        .object({ offset: z.number().int().nonnegative() })
        .parse(f.payload);
      if (!ws.uploadChunk || (!offset && !(await ws.sessionCwd(sessionId))))
        throw new Error('File upload unavailable for this session.');
      return ws.uploadChunk(sessionId, f.payload);
    }
    if (f.method === 'generatedImage') {
      const { name, offset } = z
        .object({
          name: z.string().regex(/^[A-Za-z0-9_-]+[.]png$/),
          offset: z.number().int().nonnegative(),
        })
        .parse(f.payload);
      if (!ws.generatedImage) throw new Error('Generated images unavailable.');
      return ws.generatedImage(sessionId, name, offset);
    }
    if (f.method === 'agentHistory') {
      return savedTransfer(
        ChunkRequest.parse(f.payload),
        sessionId,
        async (id, _exact, agentId) => {
          if (!ws.agentHistory || id.length > 200)
            throw new Error('Agent history unavailable.');
          return ws.agentHistory(sessionId, id, agentId);
        },
      );
    }
    if (f.method === 'sessionHistory') {
      const full = z.object({ chunk: ChunkRequest }).safeParse(f.payload);
      if (full.success)
        return savedTransfer(full.data.chunk, sessionId, async (id) => {
          const saved = await ws.history?.(sessionId);
          const item = saved?.items.find((it) => it.id === id);
          if (!item) throw new Error('Saved message unavailable.');
          return { items: [item], more: false };
        });
      const { before } = z
        .object({ before: z.number().int().nonnegative().optional() })
        .parse(f.payload ?? {});
      const snap = await ws.history?.(sessionId);
      if (!snap)
        throw new Error('No saved history is available for this session.');
      let at = Math.min(before ?? snap.items.length, snap.items.length);
      const items: ProxySnapshot['items'] = [];
      let remaining =
        MAX_FRAME_BYTES - 4096 - jsonBytes({ ...snap, items: [] });
      while (at > 0 && items.length < 150) {
        const original = snap.items[at - 1];
        // Keep long answers intact when they fit on a page by themselves.
        const item =
          (original.kind === 'user' || original.kind === 'assistant') &&
          jsonBytes(original) < MAX_FRAME_BYTES - 8192
            ? original
            : trimItem(original, 2000, 12000).item;
        const size = jsonBytes(item) + 1;
        if (size > remaining) {
          if (items.length) break;
          throw new Error('A saved message is too large for phone access.');
        }
        items.push(item);
        remaining -= size;
        at--;
      }
      return { snap: { ...snap, items: items.reverse() }, before: at };
    }
    const cwd = await ws.sessionCwd(sessionId);
    if (cwd === null || cwd === '')
      throw new Error('That session is not on this computer.');
    if (f.method.startsWith('aiComments.')) return handleAi(f, sessionId, cwd);
    switch (f.method) {
      case 'previewSite': {
        if (!ws.previewSite)
          throw new Error(
            'Update Ugly Code on your computer to preview websites.',
          );
        return ws.previewSite(
          JSON.stringify([sessionId, f.viewerId]),
          PreviewAction.parse(f.payload),
        );
      }
      case 'previewFile': {
        if (!ws.previewFile)
          throw new Error(
            'Update Ugly Code on your computer to preview files.',
          );
        return ws.previewFile(sessionId, cwd, ReadPart.parse(f.payload));
      }
      case 'chatPreview': {
        const { path, offset } = z
          .object({
            path: z.string().min(1).max(4096),
            offset: z.number().int().nonnegative(),
          })
          .parse(f.payload);
        if (!ws.chatPreview) throw new Error('Image unavailable.');
        return ws.chatPreview(sessionId, path, cwd, offset);
      }
      case 'resolveChatFile': {
        const { path } = ReadFilePayloadSchema.parse(f.payload);
        // Prefer the exact path. A workspace session may contain links relative
        // to one of its child repositories. Never guess between two matches.
        if (!isInside(path, cwd))
          throw new Error('That file is outside this session.');
        if (await inside(path, cwd)) return { path };
        const prefix = cwd.endsWith('/') ? cwd : cwd + '/';
        if (!path.startsWith(prefix) || path.split('/').includes('..'))
          return { path };
        const suffix = path.slice(prefix.length);
        const dirs = (await ws.tree(cwd)).filter(
          (entry) => entry.isDir && !entry.name.startsWith('.'),
        );
        if (dirs.length > 250) return { path };
        let match: string | undefined;
        for (let start = 0; start < dirs.length; start += 16) {
          const candidates = await Promise.all(
            dirs.slice(start, start + 16).map(async (dir) => {
              const file = dir.path + '/' + suffix;
              return (await inside(file, cwd)) ? file : null;
            }),
          );
          for (const candidate of candidates)
            if (candidate) {
              if (match)
                throw new Error(
                  'Multiple projects contain this file. Open it from Code.',
                );
              match = candidate;
            }
        }
        return { path: match ?? path };
      }
      case 'turns':
        return ws.turns(cwd, sessionId);
      case 'codeReview': {
        const payload = z
          .object({
            kind: z.string(),
            offset: z.number().int().nonnegative().optional(),
          })
          .parse(f.payload);
        if (payload.kind === 'projects')
          return projectsFor(await reviewContext(cwd, sessionId));
        const query = ReviewRequest.parse(f.payload);
        if (
          query.kind === 'projects' ||
          !ws.sessionWork ||
          (await inside(query.cwd, cwd)) === null
        )
          throw new Error(FOREIGN_REPO);
        await checkRoot(cwd, query.cwd, sessionId);
        const result = await codeReview(query, ws.sessionWork);
        if (result.kind !== 'blob') return result;
        // A commit blob is immutable, so offsets remain stable between frames.
        const start = payload.offset ?? 0;
        let text = result.text.slice(start, start + PHONE_TEXT_MAX);
        while (jsonBytes(text) > MAX_FRAME_BYTES - 2048)
          text = text.slice(0, Math.floor(text.length / 2));
        return {
          kind: 'blob',
          text,
          more: start + text.length < result.text.length,
        };
      }
      case 'diff': {
        const p = DiffPayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad diff request');
        await checkRoot(cwd, p.data.root, sessionId);
        const d = await ws.diff(p.data.root, sessionId, p.data.scope, cwd);
        if (d.diff === null) return d;
        const committed = d.committed ?? [];
        // The list of committed files shares the frame with the diff.
        const c =
          committed.length > 0
            ? fitDiff(d.diff, PHONE_TEXT_MAX * 0.8)
            : capDiff(d.diff, PHONE_TEXT_MAX);
        return {
          diff: c.diff,
          truncated: d.truncated || c.truncated === true,
          ...(committed.length > 0
            ? { committed: committedIn(c.diff, committed) }
            : {}),
        };
      }
      case 'commits': {
        const p = CommitsPayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad commits request');
        await checkRoot(cwd, p.data.root, sessionId);
        return ws.commits(p.data.root);
      }
      case 'repos': {
        const p = ReposPayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad repos request');
        // Only paths inside the session reach git: no command runs elsewhere, and
        // no root comes back that diff or commit would refuse.
        const real = await Promise.all(p.data.paths.map((x) => inside(x, cwd)));
        return sessionRepos(
          cwd,
          p.data.paths.filter((_, i) => real[i] !== null),
          sessionId,
        );
      }
      case 'sessionWork': {
        if (ws.sessionWork === undefined)
          throw new Error('Not available on this computer.');
        const work = await ws.sessionWork(cwd, sessionId);
        // A phone reads the session's folder only.
        return workReply(
          {
            ...work,
            files: work.files.filter((x) => isInside(x.path, cwd)),
            absent: work.absent.filter((x) => isInside(x, cwd)),
            moved: new Map(
              [...work.moved].filter(([, to]) => isInside(to, cwd)),
            ),
          },
          cwd,
          PHONE_TEXT_MAX,
        );
      }
      case 'commit': {
        const p = CommitPayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad commit request');
        await checkRoot(cwd, p.data.root, sessionId);
        // The desktop's rule: committing under a turn would race Claude's writes.
        if (await ws.sessionRunning(sessionId))
          throw new Error(COMMIT_WHILE_RUNNING);
        return ws.commit(p.data.root, p.data.paths, p.data.message);
      }
      case 'attachDesktopFile': {
        const { path } = ReadFilePayloadSchema.parse(f.payload);
        const resolved = await inside(path, cwd);
        if (!resolved || !ws.attachDesktopFile)
          throw new Error(
            'Cannot attach this file. Choose a file inside the session folder.',
          );
        return ws.attachDesktopFile(sessionId, resolved);
      }
      case 'tree': {
        const p = TreePayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad tree request');
        if ((await inside(p.data.dir, cwd)) === null)
          throw new Error('That folder is outside this session.');
        return ws.tree(p.data.dir);
      }
      case 'readFile': {
        const p = ReadFilePayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad readFile request');
        if ((await inside(p.data.path, cwd)) === null) {
          const out: CodeFileResult = { kind: 'blocked', reason: 'outside' };
          return out;
        }
        const r = await ws.readFile(p.data.path, cwd);
        if (r.kind !== 'text' || r.text.length <= PHONE_TEXT_MAX) return r;
        return { ...r, text: r.text.slice(0, PHONE_TEXT_MAX), truncated: true };
      }
      default:
        throw new Error(`Unknown session method: ${f.method}`);
    }
  };

  const handleSession = async (
    f: Extract<RelayFrame, { kind: 'call' }>,
    sessionId: string,
  ): Promise<unknown> => {
    if (f.method === 'outputChunk') {
      try {
        return await o.tasks.call(sessionId, 'outputChunk', f.payload);
      } catch {
        return outputChunk(f.payload);
      }
    }
    if (WORKSPACE_METHODS.has(f.method)) return handleWorkspace(f, sessionId);
    // Forks work while their sessions are not running, like Changes and Code.
    if (isForkMethod(f.method)) {
      if (hostForks === null)
        throw new Error('Forks are not available on this computer.');
      return hostForks(f.method, sessionId, f.payload);
    }
    const live = await o.tasks.liveSessions();
    if (!live.includes(sessionId)) throw new Error(notRunning());
    switch (f.method) {
      case 'settingsRead': {
        const request = SettingsRead.safeParse(f.payload);
        if (!request.success) throw new Error('Bad settings request');
        return phoneSettings(
          await o.tasks.call(sessionId, 'agentSettings', request.data),
        );
      }
      case 'editQueue':
        return o.tasks.call(sessionId, 'editQueue', QueueEdit.parse(f.payload));
      case 'steerQueued': {
        const request = z
          .object({
            index: z.number().int().nonnegative(),
            token: z.string().min(1).max(1024),
          })
          .parse(f.payload);
        return o.tasks.call(sessionId, 'steerQueued', request);
      }
      case 'stopSubagent': {
        const request = z
          .object({ toolUseId: z.string().min(1).max(200) })
          .parse(f.payload);
        return o.tasks.call(sessionId, 'stopSubagent', request);
      }
      case 'approvalChunk':
        return o.tasks.call(sessionId, 'approvalChunk', f.payload);
      case 'historyChunk':
        return o.tasks.call(sessionId, 'historyChunk', f.payload);
      case 'attach': {
        holdLease(sessionId, f.viewerId);
        // A task event can arrive while its snapshot crosses IPC. A cursor-aware
        // client can discard duplicates, but cannot recover an event we hide.
        const beforeRead = seqs.get(sessionId) ?? 0;
        const r = ProxySnapshotSchema.safeParse(
          await o.tasks.call(sessionId, 'attach'),
        );
        if (!r.success)
          throw new Error('The session sent a malformed snapshot.');
        const lease = leases.get(sessionId);
        if (
          lease &&
          r.data.cursor &&
          (lease.cursor?.run !== r.data.cursor.run ||
            lease.cursor.seq < r.data.cursor.seq)
        )
          lease.cursor = r.data.cursor;
        let max = 150;
        let t = trimSnapshot(r.data, max);
        while (jsonBytes(t.snap) > MAX_FRAME_BYTES - 2048 && max > 1) {
          max = Math.floor(max / 2);
          t = trimSnapshot(r.data, max, 500, max < 4 ? 4500 : 12000);
        }
        const out: RemoteSnapshot = {
          snap: { ...t.snap, pending: oneTimeOnly(t.snap.pending) },
          seq:
            r.data.cursor &&
            lease?.cursor?.run === r.data.cursor.run &&
            lease.cursor.seq > r.data.cursor.seq
              ? beforeRead
              : (seqs.get(sessionId) ?? 0),
          run,
          trimmed: t.trimmed,
          supportsTargetRun: true,
          direct: true,
        };
        return out;
      }
      case 'send': {
        const p = SendPayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad send request');
        return o.tasks.call(sessionId, 'send', {
          text: p.data.text,
          callId: f.callId,
        });
      }
      case 'answer': {
        const p = AnswerPayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad answer request');
        const d = p.data.decision;
        // One-time only from a phone: an "always" is dropped, never forwarded.
        const decision =
          d.behavior === 'allow'
            ? {
                behavior: 'allow' as const,
                ...(d.answers !== undefined ? { answers: d.answers } : {}),
              }
            : d;
        return o.tasks.call(sessionId, 'answer', {
          approvalId: p.data.approvalId,
          phone: true,
          ...(p.data.reviewToken ? { reviewToken: p.data.reviewToken } : {}),
          decision,
        });
      }
      case 'interrupt':
        return o.tasks.call(
          sessionId,
          'interrupt',
          ChatCursorSchema.nullish().parse(f.payload) ?? undefined,
        );
      case 'ping': {
        const p = PingPayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad ping request');
        holdLease(sessionId, f.viewerId);
        const reply = await o.tasks.call(sessionId, 'ping', {
          viewerId: f.viewerId,
          visible: p.data.visible,
          remote: true,
        });
        const cursor = ChatCursorSchema.safeParse(
          reply && typeof reply === 'object' && 'cursor' in reply
            ? reply.cursor
            : undefined,
        ).data;
        // The phone's relay sequence cannot see a loss between the proxy task
        // and this host. Renew that listener too when the task is ahead.
        const lease = leases.get(sessionId);
        const observed = lease?.cursor;
        if (
          cursor &&
          lease?.cursor &&
          (cursor.run !== lease.cursor.run || cursor.seq > lease.cursor.seq)
        ) {
          log(
            `[chat-sync] renewing host listener for ${sessionId} at ${lease.cursor.seq}, task at ${cursor.seq}`,
          );
          lease.renewals++;
          lease.unlisten();
          lease.unlisten = o.tasks.listen(sessionId, (e) => {
            onProxyEvent(sessionId, e);
          });
          lease.cursor = cursor;
        }
        return {
          ok: true,
          run,
          seq: seqs.get(sessionId) ?? 0,
          ...(cursor ? { cursor } : {}),
          ...(lease
            ? {
                host: {
                  observed,
                  posted: lease.posted,
                  failed: lease.failed,
                  delivered: lease.delivered,
                  renewals: lease.renewals,
                },
              }
            : {}),
        };
      }
      case 'undoTurn':
      case 'undoPreview': {
        const p = UndoPayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error(`Bad ${f.method} request`);
        return o.tasks.call(sessionId, f.method, { turn: p.data.turn });
      }
      case 'recoveries':
        return o.tasks.call(sessionId, 'recoveries');
      case 'restoreRecovery': {
        const p = RestoreRecoveryPayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad restoreRecovery request');
        return o.tasks.call(sessionId, 'restoreRecovery', { ref: p.data.ref });
      }
      default:
        throw new Error(`Unknown session method: ${f.method}`);
    }
  };

  const handleComputer = async (
    f: Extract<RelayFrame, { kind: 'call' }>,
  ): Promise<unknown> => {
    switch (f.method) {
      case 'pickerStart':
        return ws.folders.pickerStart();
      case 'listDir': {
        const p = ListDirPayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad listDir request');
        return ws.folders.listDir(p.data.path);
      }
      case 'gitFile': {
        const { root, path, tree } = z
          .object({
            root: z.string().startsWith('/'),
            path: z.string().startsWith('/'),
            tree: z.boolean(),
          })
          .parse(f.payload);
        if (!(await isGitRepo(root)) || (await inside(path, root)) === null)
          throw new Error('Choose a file in the repository.');
        if (tree) return ws.tree(path);
        const file = await ws.readFile(path, root);
        return file.kind === 'text' && file.text.length > PHONE_TEXT_MAX
          ? {
              ...file,
              text: file.text.slice(0, PHONE_TEXT_MAX),
              truncated: true,
            }
          : file;
      }
      case 'githubAuth':
        return githubAuth(f.payload);
      case 'gitSearch':
        return gitSearch(f.payload);
      case 'gitWorkspace':
        return gitWorkspace(f.payload);
      case 'findRepos': {
        const p = FindReposPayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad findRepos request');
        return ws.folders.findRepos(p.data?.refresh);
      }
      case 'newSession': {
        const p = NewSessionPayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad newSession request');
        // The picker's own rules decide which folders exist and can be opened.
        const listing = await ws.folders.listDir(p.data.cwd);
        return ws.newSession(listing.path, p.data.harness ?? 'claude');
      }
      case 'markSessionsSeen': {
        const p = MarkSeenPayloadSchema.array()
          .min(1)
          .max(100)
          .safeParse(f.payload);
        if (!p.success || p.data.some((m) => m.at < 0 || m.at > o.now()))
          throw new Error('Bad markSessionsSeen request');
        if (!o.shelf?.markSessionsSeen) throw new Error('Not available here.');
        await o.shelf.markSessionsSeen(p.data);
        return { ok: true };
      }
      case 'setFavorite': {
        const p = SetFavoritePayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad setFavorite request');
        if (o.shelf === undefined) throw new Error('Not available here.');
        await o.shelf.setFavorite(p.data.sessionId, p.data.favorite);
        return { ok: true };
      }
      case 'renameSession': {
        const p = RenameSessionPayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad renameSession request');
        if (o.shelf === undefined) throw new Error('Not available here.');
        return {
          ok: true,
          title: await o.shelf.rename(p.data.sessionId, p.data.title),
        };
      }
      default:
        throw new Error(`Unknown computer method: ${f.method}`);
    }
  };

  const handleCall = async (
    f: Extract<RelayFrame, { kind: 'call' }>,
  ): Promise<void> => {
    try {
      if (f.uiBuildId && f.uiBuildId !== buildId) {
        if (
          !/^\d{10,}$/.test(f.uiBuildId) ||
          !/^\d{10,}$/.test(buildId) ||
          BigInt(f.uiBuildId) < BigInt(buildId)
        )
          throw new Error(
            'CLIENT_UPGRADE_REQUIRED: Reload to reconnect to this desktop.',
          );
        const updating = await o.onNewClient?.(f.uiBuildId);
        throw new Error(
          updating
            ? 'The desktop link is updating. Reconnect in a moment.'
            : 'Open the latest Ugly Code on your desktop to reconnect.',
        );
      }
      let result: unknown;
      if (f.method === 'list') {
        const c = o.computer();
        const p = ListPayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad list request');
        const sessions = await o.listRows(p.data?.include);
        // Optional agent menus must never crowd session navigation out of a relay frame.
        if (jsonBytes(sessions) > MAX_FRAME_BYTES - 4096)
          for (const row of sessions) delete row.agentRows;
        // Preserve navigation and read markers ahead of optional snippets.
        if (jsonBytes(sessions) > MAX_FRAME_BYTES - 4096)
          for (const row of sessions) delete row.updatePreview;
        result = {
          computer: {
            id: c.id,
            name: c.name,
            ...(ws.history ? { history: true } : {}),
          },
          sessions,
        };
      } else if (f.method === 'start') {
        const p = StartPayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad start request');
        result = await resumeSession(f.viewerId, p.data, f.targetRun);
      } else if (PICKER_METHODS.has(f.method)) {
        result = await handleComputer(f);
      } else {
        if (f.sessionId === undefined)
          throw new Error(`${f.method} needs a session`);
        result = await handleSession(f, f.sessionId);
      }
      await reply(f, { ok: true, result });
    } catch (e) {
      await reply(f, { ok: false, error: errText(e) });
    }
  };

  const offFrame = o.link.onFrame((f) => {
    // Only calls for this computer. The frame came through our own user's socket,
    // and the server already checked the computer is that user's.
    if (
      stopped ||
      f.kind !== 'call' ||
      f.computerId !== o.computer().id ||
      (f.targetRun !== undefined && f.targetRun !== run)
    )
      return;
    void handleCall(f);
  });
  const offOpen = o.link.onOpen(() => {
    void register().then(() => (registered ? heartbeat() : undefined));
  });

  return {
    async tick() {
      if (stopped) return;
      const now = o.now();
      pruneScans();
      for (const [sid, l] of leases) {
        for (const [vid, until] of l.viewers)
          if (until <= now) l.viewers.delete(vid);
        if (l.viewers.size === 0) dropLease(sid, l);
      }
      if (
        o.link.state() === 'open' &&
        (!registered || now - lastRegister > REGISTER_EVERY_MS)
      )
        await register();
      if (
        o.link.state() === 'open' &&
        registered &&
        now - lastBeat >= HEARTBEAT_MS
      )
        await heartbeat();
      // Push decisions from every live proxy's presence.
      let live: string[];
      try {
        live = await o.tasks.liveSessions();
      } catch (e) {
        log(`remote: listing live sessions failed: ${errText(e)}`);
        return;
      }
      let forks = new Set<string>();
      if (o.forkIds !== undefined)
        try {
          forks = await o.forkIds();
        } catch (e) {
          log(`remote: listing forks failed: ${errText(e)}`);
        }
      const presence: TurnPresence[] = [];
      const activeForks = new Set<string>();
      for (const sessionId of live) {
        try {
          const r = StatusSchema.safeParse(
            await o.tasks.call(sessionId, 'status'),
          );
          if (!r.success) continue;
          const s = r.data;
          if (
            forks.has(sessionId) ||
            (s.sessionId !== undefined && forks.has(s.sessionId))
          )
            activeForks.add(sessionId);
          presence.push({
            sessionId,
            ...(s.sessionId !== undefined ? { threadId: s.sessionId } : {}),
            pending: s.pending,
            // A background agent can still be working after the main turn ends.
            state: (s.agents ?? 0) > 0 ? 'running' : s.state,
            ...(s.needsYouSince !== undefined
              ? { needsYouSince: s.needsYouSince }
              : {}),
            ...(s.lastTurnEndedAt !== undefined
              ? { lastTurnEndedAt: s.lastTurnEndedAt }
              : {}),
            ...(s.lastLookedAt !== undefined
              ? { lastLookedAt: s.lastLookedAt }
              : {}),
            ...(s.lastVisibleAt !== undefined
              ? { lastVisibleAt: s.lastVisibleAt }
              : {}),
            ...(s.lookingNow !== undefined ? { lookingNow: s.lookingNow } : {}),
          });
        } catch {
          /* a busy proxy answers next tick */
        }
      }
      const notificationName = async (id: string) => {
        const thread = presence.find((s) => s.sessionId === id)?.threadId ?? id;
        try {
          const rows = await o.listRows(thread);
          const title = (
            rows.find((r) => r.sessionId === thread) ??
            rows.find((r) => r.sessionId === id)
          )?.title
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 120);
          return title ? { sessionTitle: title } : {};
        } catch {
          // A slow or unavailable index shouldn't prevent the alert.
          return {};
        }
      };
      for (const sessionId of policy.decide(now, presence)) {
        try {
          const harness = o.tasks.harnessOf?.(sessionId);
          await o.link.post('remoteNotify', {
            ...(await notificationName(sessionId)),
            computerId: o.computer().id,
            sessionId,
            ...(harness === 'codex' ? { harness } : {}),
          });
        } catch (e) {
          log(`remote: push for ${sessionId} failed: ${errText(e)}`);
        }
      }
      const completed = presence.filter(
        (s) =>
          s.lastTurnEndedAt !== undefined &&
          s.state === 'idle' &&
          !s.pending &&
          !s.lookingNow,
      );
      if (!completed.length) return;
      let seen: Readonly<Record<string, number>> = {};
      try {
        seen = (await o.seenTimes?.()) ?? {};
      } catch (e) {
        // Do not announce what may have been watched: try again next tick.
        log(`remote: reading seen times failed: ${errText(e)}`);
        return;
      }
      const turns = completed.map((f): TurnPresence => {
        // A new Codex session's page marks its own id, compare the thread id.
        const at = Math.max(
          seen[f.sessionId] ?? 0,
          f.threadId !== undefined ? (seen[f.threadId] ?? 0) : 0,
        );
        return at > 0 ? { ...f, seenAt: at } : f;
      });
      for (const sessionId of policy.decideTurnDone(now, turns)) {
        try {
          const harness = o.tasks.harnessOf?.(sessionId);
          await o.link.post('remoteNotify', {
            ...(await notificationName(sessionId)),
            computerId: o.computer().id,
            sessionId,
            kind: activeForks.has(sessionId) ? 'fork_done' : 'turn_done',
            ...(harness === 'codex' ? { harness } : {}),
          });
        } catch (e) {
          log(`remote: completion push for ${sessionId} failed: ${errText(e)}`);
        }
      }
    },
    register,
    async goingAway(reason) {
      if (reason !== 'sleep') beatStopped = true;
      awayCount++;
      // The next periodic beat is a full interval away, so a tick in the seconds
      // before the Mac sleeps cannot send a plain beat that clears "Asleep".
      lastBeat = o.now();
      try {
        // No time to run the checks inside Studio's budget: send what is known.
        const health = lastHealth ?? unknownHealth(timeZone());
        await o.link.post('remoteHeartbeat', {
          computerId: o.computer().id,
          health,
          away: reason,
        });
      } catch (e) {
        log(`remote: the going-away heartbeat failed: ${errText(e)}`);
      }
    },
    stop() {
      stopped = true;
      offFrame();
      offOpen();
      for (const [sid, l] of leases) dropLease(sid, l);
    },
    status() {
      return {
        connected: o.link.state() === 'open',
        registered,
        ...(error !== undefined ? { error } : {}),
        watching: [...leases.values()].reduce((n, l) => n + l.viewers.size, 0),
      };
    },
  };
}
