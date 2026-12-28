import { CODEX_RETRY_PREFIX } from '../../../shared/harness/codexRetry';
import { updatePreview } from '../proxy/updatePreview';
import { cleanInput } from '../../../shared/harness/richOutput';
import {
  type DynamicTool,
  ToolCall,
  runTool,
  toolResponse,
} from './dynamicTools';
import { messageDiagnostics } from '../proxy/messageDiagnostics';
import { agentActivity } from '../proxy/agentActivity';
import { type QueueEdit } from '../../../shared/harness/queueEdit';
import { codexInput } from '../proxy/attachmentInputs';
import { splitFiles } from '../../../shared/harness/chatFiles';
// Owns one `codex app-server` (one thread) plus every pending approval and
// question: the Codex twin of proxy/SessionProxy.ts, publishing the same
// ProxySnapshot / ProxyEvent wire. All side effects (the app-server, git
// snapshots, task publishing, the choice store) are injected through
// CodexProxyDeps.
//
// Session id. Codex picks a thread's id at thread/start, so a new session is
// opened with a page-chosen id (the task id) and the proxy reports the real
// thread id once it exists: attach's snapshot.sessionId, status's sessionId and
// a meta event. Everything keyed by session from then on (git snapshots, the
// model pick) uses the thread id, so a later resume by thread id finds it.
//
// Turn numbers. Our turn n is the Codex turn at index n-1 of the thread's turn
// list: history turns (thread/turns/list), then every main-thread turn/started
// (ours, /compact, /review, or one Codex starts by itself). The Codex turn id
// of each n is kept for fork(n) (thread/fork lastTurnId) and interrupt.
//
// Inherit Codex permissions until explicitly overridden for this live session.
import { formContent, safeAuthUrl } from '../../../shared/harness/elicitation';
import { PendingQueue } from '../proxy/pendingQueue';
import type { QueueStore } from '../proxy/queueStore';
import { codexSettings } from './agentSettings';
import type {
  SettingRow,
  SettingsRequest,
} from '../../../shared/harness/agentSettings';
import {
  codexOverride,
  type CodexPermission,
} from '../../../shared/harness/codexPermissions';
import type {
  AgentRow,
  ApprovalDecision,
  ChatItem,
  PendingApproval,
  ProxyEvent,
  ProxySnapshot,
  ProxyState,
  RecoveryPoint,
  SubagentItem,
  UndoPreview,
  UndoResult,
  UsageInfo,
} from '../../../shared/harness/types';
import { isAbsoluteCliPath } from '../../../shared/harness/cliPath';
import {
  EFFORT_LEVELS,
  fitChoice,
  type EffortLevel,
  type ModelOption,
  type SessionChoice,
} from '../../../shared/harness/sessionChoice';
import type { HarnessProxy } from '../proxy/harnessProxy';
import {
  PresenceTracker,
  type Presence,
  type ViewerReport,
} from '../proxy/presence';
import {
  initialCodexState,
  itemsFromTurns,
  reduceCodexNotification,
  turnEndItem,
  turnPaths,
  unwrapShell,
  type CodexState,
} from './adapter';
import type { AppServer } from './appServer';
import {
  FileSystemEntrySchema,
  ModelListResultSchema,
  parseNotification,
  parseServerRequest,
  ReviewStartResultSchema,
  ThreadSessionResultSchema,
  ThreadTurnsListResultSchema,
  TurnStartResultSchema,
  type ApprovalResponse,
  type CodexNotification,
  type CodexServerRequest,
  type ElicitationResponse,
  type FileSystemEntry,
  type LegacyApprovalResponse,
  type PermissionsApprovalResponse,
  type RequestId,
  type RequestPermissionProfile,
  type RequestUserInputResponse,
  type ServerRequestParams,
  type Turn,
} from './protocol';
import { z } from 'zod';

/** Stop the proxy after this long with nothing running, nothing pending and no viewer pinging. */
export const IDLE_STOP_MS = 15 * 60_000;
/** While a sub-agent still runs, stop only after this long with nothing heard at all. */
export const SUBAGENT_IDLE_CEILING_MS = 2 * 60 * 60_000;
/** After the session ends, stay up this long so attached viewers see why. */
export const ERROR_EXIT_MS = 3000;
/** The slash commands the composer offers for Codex (ruling 13). */
export const CODEX_SLASH_COMMANDS = [
  'compact',
  'review',
  'review branch',
  'review commit',
  'review custom',
  'goal',
  'goal pause',
  'goal resume',
  'goal clear',
];
export function reviewTarget(cmd: string) {
  if (cmd === '/review') return { type: 'uncommittedChanges' };
  const match = /^\/review\s+(branch|commit|custom)\s+([\s\S]+)$/.exec(cmd);
  if (!match)
    throw new Error(
      'Use /review, /review branch <name>, /review commit <sha> or /review custom <instructions>.',
    );
  const value = match[2].trim();
  if (match[1] === 'branch') return { type: 'baseBranch', branch: value };
  if (match[1] === 'commit') return { type: 'commit', sha: value, title: null };
  return { type: 'custom', instructions: value };
}
const goalSchema = z.object({
  goal: z
    .object({
      objective: z.string(),
      status: z.string(),
      tokensUsed: z.number(),
      tokenBudget: z.number().nullish(),
    })
    .nullable(),
});
/** Lines of the app-server's stderr shown when it dies. */
const STDERR_LINES = 6;
/** model/list pages read at most. */
const MODEL_PAGES = 5;
/**
 * A resumed session shows the items of its last this-many turns. A long thread's
 * full history is hundreds of MB (830 turns: 648 MB), so thread/resume is asked
 * for none and the chat is rebuilt from a newest-first page instead.
 */
export const CODEX_HISTORY_TURNS = 50;
/** Turns per thread/turns/list page of bare ids (the server may send fewer). */
const TURN_ID_PAGE = 200;
/**
 * The thread's turns could not be counted at resume, so our turn numbers would
 * restart at 1 and land on refs earlier turns already own: no snapshots are taken
 * (nothing can be undone) and nothing forks in this process.
 */
export const CODEX_TURNS_UNKNOWN =
  'Earlier turns of this session could not be counted, so turns cannot be undone or forked until it is reopened.';
/** Page requests per listing; a runaway cursor stops here. */
const MAX_TURN_PAGES = 10_000;

export interface CodexProxyParams {
  /** The thread id (resume), or the page's placeholder id (new session). */
  sessionId: string;
  cwd: string;
  resume: boolean;
  /** The codex binary by its full path. */
  cliPath: string;
}

export interface CodexProxyDeps {
  queueStore?: QueueStore;
  shellInstructions?: string;
  dynamicTools?(): Promise<DynamicTool[]>;
  /** Spawn `codex app-server` (not yet initialized). */
  appServer(): AppServer;
  /** Developer instructions sent on thread/resume: an active fork's "work only in your folder" note, or a settled one's "you moved" (forks ruling 18). */
  developerInstructions?(): Promise<string | undefined>;
  /** Turn numbers with a turn-<n> start snapshot for this session; history turns without one cannot be undone. */
  snapshotTurns?(sessionId: string): Promise<number[]>;
  /** Turns with a turn-<n>-end snapshot and the paths each changed; fills history turn rows. */
  historyTurnEnds?(
    sessionId: string,
  ): Promise<{ turn: number; paths: string[] }[]>;
  /** Snapshot before turn n. false: no snapshot, so the turn cannot be undone. */
  snapshot(sessionId: string, turn: number): Promise<boolean>;
  /** Snapshot at the end of turn n; the absolute paths it changed, or null when unknown. */
  snapshotEnd(sessionId: string, turn: number): Promise<string[] | null>;
  restore(sessionId: string, turn: number): Promise<UndoResult>;
  undoPreview(sessionId: string, turn: number): Promise<UndoPreview>;
  listRecoveries(sessionId: string): Promise<RecoveryPoint[]>;
  restoreRecovery(sessionId: string, ref: string): Promise<UndoResult>;
  emit(e: ProxyEvent): void;
  setTaskSnapshot(s: {
    state: ProxyState;
    pending: number;
    taskAlias?: string;
  }): void;
  now(): number;
  /** The stored pick of this session (read once the thread id is known). */
  loadChoice?(sessionId: string): Promise<SessionChoice>;
  /** Keep the session's pick (and make it the default for new Codex sessions). */
  saveChoice?(sessionId: string, c: SessionChoice): Promise<void>;
}

/** An approval or question card; answered once, through settle or cancel. */
interface PendingEntry {
  approval: PendingApproval;
  /** The JSON-RPC id of the server request it answers. */
  requestId: RequestId;
  /** Resolve with the user's answer; false when the answer does not fit (the card stays). */
  settle(dec: ApprovalDecision): boolean;
  /** Answer as cancelled because nobody waits anymore (Stop, session end, resolved elsewhere). */
  cancel(): void;
}

const EmptyResultSchema = z.unknown();

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function isEffort(e: string): e is EffortLevel {
  return (EFFORT_LEVELS as readonly string[]).includes(e);
}

/** The approval response for the item-scoped command and file approvals. */
function itemDecision(dec: ApprovalDecision): ApprovalResponse {
  if (dec.behavior === 'deny') return { decision: 'decline' };
  return { decision: dec.always === true ? 'acceptForSession' : 'accept' };
}

/** A file-system entry's target in words: its path, glob, or special place. */
function entryTarget(e: FileSystemEntry): string {
  const p = e.path;
  if (p.type === 'path') return p.path;
  if (p.type === 'glob_pattern') return p.pattern;
  const v = p.value;
  const where =
    v.kind === 'unknown' && v.path ? v.path : `<${v.kind.replace(/_/g, ' ')}>`;
  return v.subpath ? `${where}/${v.subpath}` : where;
}

/**
 * The paths a permissions request names, by access: the 0.179 `entries` plus the
 * deprecated `read` / `write` lists. An entry that does not parse is shown raw.
 */
export function permissionPaths(asked: RequestPermissionProfile): {
  read: string[];
  write: string[];
  deny: string[];
  other: string[];
} {
  const out = {
    read: [...(asked.fileSystem?.read ?? [])],
    write: [...(asked.fileSystem?.write ?? [])],
    deny: [] as string[],
    other: [] as string[],
  };
  for (const raw of asked.fileSystem?.entries ?? []) {
    const r = FileSystemEntrySchema.safeParse(raw);
    if (!r.success) {
      out.other.push(JSON.stringify(raw));
      continue;
    }
    const target = entryTarget(r.data);
    const a = r.data.access;
    if (a === 'read' || a === 'write' || a === 'deny') out[a].push(target);
    else out.other.push(`${a}: ${target}`);
  }
  return out;
}

/** Ids of all the thread's turns, oldest first, without their items. */
async function listTurnIds(
  app: AppServer,
  threadId: string,
): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < MAX_TURN_PAGES; i++) {
    const page: z.output<typeof ThreadTurnsListResultSchema> = await app.call(
      'thread/turns/list',
      {
        threadId,
        cursor,
        limit: TURN_ID_PAGE,
        sortDirection: 'asc',
        itemsView: 'notLoaded',
      },
      ThreadTurnsListResultSchema,
    );
    for (const t of page.data) ids.push(t.id);
    cursor = page.nextCursor ?? null;
    if (cursor === null || page.data.length === 0) break;
  }
  return ids;
}

/** The thread's last `count` turns with their items, oldest first. */
async function recentTurns(
  app: AppServer,
  threadId: string,
  count: number,
  after: string | null = null,
): Promise<{ turns: Turn[]; next: string | null }> {
  const newestFirst: Turn[] = [];
  let cursor: string | null = after;
  for (let i = 0; i < MAX_TURN_PAGES && newestFirst.length < count; i++) {
    const page: z.output<typeof ThreadTurnsListResultSchema> = await app.call(
      'thread/turns/list',
      {
        threadId,
        cursor,
        limit: count - newestFirst.length,
        sortDirection: 'desc',
        itemsView: 'full',
      },
      ThreadTurnsListResultSchema,
      { timeoutMs: 120_000 },
    );
    newestFirst.push(...page.data);
    cursor = page.nextCursor ?? null;
    if (cursor === null || page.data.length === 0) break;
  }
  return { turns: newestFirst.slice(0, count).reverse(), next: cursor };
}

export class CodexSessionProxy implements HarnessProxy {
  private tools: DynamicTool[] = [];
  private app: AppServer | undefined;
  private historyCursor: string | null = null;
  private older = new Map<string, ChatItem>();
  private reading: Promise<void> | undefined;
  async history(before: string, exact: boolean) {
    const collect = () => [
      ...this.older.values(),
      ...this.adapter.items.values(),
    ];
    let all = collect();
    if (!exact && all[0]?.id === before && this.historyCursor !== null) {
      this.reading ??= this.fetchEarlier().finally(() => {
        this.reading = undefined;
      });
      await this.reading;
      all = collect();
    }
    const end = all.findIndex((it) => it.id === before);
    if (end < 0)
      throw new Error('The conversation changed. Reopen the session.');
    return {
      items: exact
        ? all.slice(end, end + 1)
        : all.slice(Math.max(0, end - 60), end),
      more: end > 60 || this.historyCursor !== null,
    };
  }
  private async fetchEarlier() {
    if (!this.app || !this.threadId || !this.historyCursor) return;
    const page = await recentTurns(
      this.app,
      this.threadId,
      10,
      this.historyCursor,
    );
    const n = this.turnOf.get(page.turns[0]?.id ?? '');
    if (!n || page.turns.some((t, i) => this.turnOf.get(t.id) !== n + i))
      throw new Error('Conversation history changed. Reopen this session.');
    const older = itemsFromTurns(page.turns, this.p.cwd, this.threadId, n).state
      .items;
    const snaps = this.d.snapshotTurns
      ? new Set(await this.d.snapshotTurns(this.threadId))
      : undefined;
    const ends = new Map(
      ((await this.d.historyTurnEnds?.(this.threadId)) ?? []).map((e) => [
        e.turn,
        e.paths,
      ]),
    );
    for (const [id, it] of older) {
      if (this.adapter.items.has(id)) older.delete(id);
      else if (it.kind === 'turnEnd')
        older.set(id, {
          ...it,
          paths: ends.get(it.turn) ?? it.paths,
          ...(snaps && !snaps.has(it.turn) ? { undoable: false } : {}),
        });
    }
    this.older = new Map([...older, ...this.older]);
    this.historyCursor = page.next;
  }
  private threadId: string | undefined;
  private adapter: CodexState = initialCodexState();
  private pending = new Map<string, PendingEntry>();
  /** Codex turn id of each of our turn numbers (index n-1). */
  private turnIds: string[] = [];
  private turnOf = new Map<string, number>();
  /** Last turn number given out. */
  private turn = 0;
  /** The main thread's running Codex turn. */
  private runningTurnId: string | undefined;
  private checkingAgents = false;
  private nextAgentCheck = 0;
  /** Running turn of each sub-agent thread, for stopSubagent. */
  private subTurns = new Map<string, string>();
  /** Turn number of a start request in flight, whose turn/started is ours. */
  private awaitingStart: number | undefined;
  /** A prompt is in flight, or its turn end is still being recorded. */
  private turnActive = false;
  private dispatching = false;
  private dispatchingText: string | null = null;
  private stopAfterDispatch = false;
  private stoppingTurn = false;
  private stopOnStart: number | undefined;
  private recoveredInterrupt: string | undefined;
  private queued = new PendingQueue();
  private queueRevision = 0;
  private steering: Promise<void> | undefined;
  private stoppingQueue = false;
  private noSnapshot = new Set<number>();
  /** Start snapshots of turns Codex began by itself; their end waits for them. */
  private ownTurnSnapshots = new Map<number, Promise<void>>();
  private ending: Promise<void> | null = null;
  private errorText: string | undefined;
  private errorAt: number | undefined;
  private goalRevision = 0;
  private goalCommands: Promise<void> = Promise.resolve();
  private objective: string | null = null;
  private updateGoal(objective: string | null): void {
    this.goalRevision++;
    if (objective === this.objective) return;
    this.objective = objective;
    this.d.emit({ type: 'goal', objective });
  }

  private warning: string | undefined;
  /** Set when the history's turn ids could not be listed (CODEX_TURNS_UNKNOWN). */
  private turnsUnknown = false;
  private state: ProxyState = 'starting';
  private usage: UsageInfo = {};
  private model = '';
  private permission: CodexPermission = 'configured';
  private turnPermission: CodexPermission = 'configured';
  private defaults?: {
    approvalPolicy: unknown;
    sandboxPolicy: { type: string };
  };
  private appliedPermission: CodexPermission | null = 'configured';
  private choice: SessionChoice = {};
  private choiceChain: Promise<unknown> = Promise.resolve();
  private readonly inputModalities = new Map<string, string[]>();
  private modelList: Promise<ModelOption[]> | undefined;
  private lastTask = '';
  private lastTouch: number;
  private turnStartedAt: number | undefined;
  private turnEndedAt: number | undefined;
  private cliVersion: string | undefined;
  private viewers = new PresenceTracker();
  private startPromise: Promise<void> | undefined;

  constructor(
    private readonly p: CodexProxyParams,
    private readonly d: CodexProxyDeps,
  ) {
    this.lastTouch = d.now();
  }

  /** The thread id once Codex started or resumed it; until then the page's id. */
  sessionId(): string {
    return this.threadId ?? this.p.sessionId;
  }

  /** The Codex turn id of our turn n; undefined when unknown. */
  codexTurnId(n: number): string | undefined {
    return this.turnIds[n - 1];
  }

  start(): Promise<void> {
    this.startPromise ??= this.doStart();
    return this.startPromise;
  }

  private async doStart(): Promise<void> {
    if (!isAbsoluteCliPath(this.p.cliPath))
      throw new Error(
        `Codex must be started by its full path, not "${this.p.cliPath}"`,
      );
    const app = this.d.appServer();
    this.app = app;
    app.onExit((code, tail) => {
      this.onExit(code, tail);
    });
    app.onNotification((method, params) => {
      this.onNotification(method, params);
    });
    try {
      this.tools = (await this.d.dynamicTools?.()) ?? [];
    } catch {
      this.setWarning(
        'Could not load ~/.ugly-code/dynamic-tools.json. Check the tool definitions.',
      );
    }
    this.registerServerRequests(app);
    await app.initialize();
    const forkInstructions = this.p.resume
      ? await this.d.developerInstructions?.()
      : undefined;
    const developerInstructions = [forkInstructions, this.d.shellInstructions]
      .filter(Boolean)
      .join('\n\n');
    const instructions = developerInstructions ? { developerInstructions } : {};
    const resume = () =>
      app.call(
        'thread/resume',
        {
          threadId: this.p.sessionId,
          cwd: this.p.cwd,
          excludeTurns: true,
          ...instructions,
        },
        ThreadSessionResultSchema,
        { timeoutMs: 120_000 },
      );
    // A previous app-server can take a moment to release its writer on exit.
    // Only retry an explicit lock refusal, never an ambiguous start failure.
    const resumeWhenFree = async () => {
      for (const delay of [300, 800, 1600, 0]) {
        try {
          return await resume();
        } catch (e) {
          if (!/already has an active writer/i.test(errText(e))) throw e;
          if (delay)
            await new Promise<void>((resolve) => {
              setTimeout(resolve, delay);
            });
        }
      }
      throw new Error(
        'Another Codex process is writing to this session. Close it there and try again.',
      );
    };
    const r = this.p.resume
      ? await resumeWhenFree()
      : await app.call(
          'thread/start',
          {
            cwd: this.p.cwd,
            ...instructions,
            ...(this.tools.length
              ? {
                  dynamicTools: this.tools.map(
                    ({ name, description, inputSchema }) => ({
                      type: 'function',
                      name,
                      description,
                      inputSchema,
                    }),
                  ),
                }
              : {}),
          },
          ThreadSessionResultSchema,
        );
    if (r.approvalPolicy !== undefined && r.sandbox !== undefined)
      this.defaults = {
        approvalPolicy: r.approvalPolicy,
        sandboxPolicy: r.sandbox,
      };
    const threadId = r.thread.id;
    this.threadId = threadId;
    this.queued = new PendingQueue(this.d.queueStore, threadId);
    if (this.p.resume) this.queued.restore();
    if (r.thread.cliVersion) this.cliVersion = r.thread.cliVersion;
    if (this.p.resume) {
      await this.loadHistory(app, threadId);
      // Older app-servers do not support goals. Never block a resume on this read.
      const revision = this.goalRevision;
      void app
        .call('thread/goal/get', { threadId }, goalSchema)
        .then(({ goal }) => {
          if (revision === this.goalRevision && goal?.status === 'active')
            this.updateGoal(goal.objective);
        })
        .catch(() => undefined);
    } else this.adapter = initialCodexState({ threadId });
    if (this.d.loadChoice) {
      try {
        this.choice = await this.d.loadChoice(threadId);
      } catch (e) {
        console.warn('CodexSessionProxy: reading the model pick failed', e);
      }
    }
    this.model = this.choice.model ?? r.model ?? '';
    if (this.state === 'error') return; // it died while starting
    this.state = 'idle';
    this.publishState();
    this.checkRunningAgents();
    this.d.emit({
      type: 'meta',
      slashCommands: [...CODEX_SLASH_COMMANDS],
      model: this.model,
      choice: { ...this.choice },
      ...(this.defaults
        ? {
            codexMode: this.permission,
            codexFullAccess: this.permission === 'full',
          }
        : {}),
      sessionId: threadId,
      ...(this.cliVersion !== undefined ? { cliVersion: this.cliVersion } : {}),
    });
  }

  /** Every turn id in order, then the items of the last CODEX_HISTORY_TURNS turns. */
  private async loadHistory(app: AppServer, threadId: string): Promise<void> {
    let ids: string[] = [];
    let recent: Turn[] = [];
    try {
      ids = await listTurnIds(app, threadId);
    } catch (e) {
      // Numbering from 1 would collide with earlier turns' snapshot refs and fork
      // the wrong turn: mark the turns unknown instead (no undo, no fork).
      console.warn('CodexSessionProxy: listing turn ids failed', e);
      this.turnsUnknown = true;
      this.warning = `Earlier messages could not be loaded (${errText(e)}). New messages still work. ${CODEX_TURNS_UNKNOWN}`;
    }
    if (!this.turnsUnknown)
      try {
        const page = await recentTurns(app, threadId, CODEX_HISTORY_TURNS);
        recent = page.turns;
        this.historyCursor = page.next;
      } catch (e) {
        console.warn('CodexSessionProxy: loading history failed', e);
        this.warning = `Earlier messages could not be loaded (${errText(e)}). New messages still work.`;
      }
    // A turn that began between the two listings is appended to the ids.
    for (const t of recent) if (!ids.includes(t.id)) ids.push(t.id);
    const firstTurn =
      recent.length > 0 ? ids.indexOf(recent[0]?.id ?? '') + 1 : 1;
    const h = itemsFromTurns(recent, this.p.cwd, threadId, firstTurn);
    const state = { ...h.state, threadId };
    this.turnIds = ids;
    this.turnIds.forEach((id, i) => this.turnOf.set(id, i + 1));
    this.turn = this.turnIds.length;
    try {
      const ends = (await this.d.historyTurnEnds?.(threadId)) ?? [];
      const snaps = this.d.snapshotTurns
        ? new Set(await this.d.snapshotTurns(threadId))
        : undefined;
      const items = new Map(state.items);
      const endPaths = new Map(ends.map((e) => [e.turn, e.paths]));
      for (const [id, it] of items) {
        if (it.kind !== 'turnEnd') continue;
        const paths = endPaths.get(it.turn);
        const undoable = snaps === undefined || snaps.has(it.turn);
        items.set(id, {
          ...it,
          ...(paths !== undefined ? { paths } : {}),
          ...(undoable ? {} : { undoable: false }),
        });
      }
      state.items = items;
    } catch (e) {
      console.warn('CodexSessionProxy: rebuilding turn rows failed', e);
    }
    this.adapter = state;
    // The last history turn may still run (a reattach to a live thread).
    const last = recent.at(-1);
    if (last?.status === 'inProgress') {
      this.runningTurnId = last.id;
      this.turnActive = true;
    }
  }

  updatePreview(): string | undefined {
    const first = this.pending.values().next().value;
    return updatePreview(
      this.state,
      this.adapter.items.values(),
      first?.approval,
    );
  }

  status(): {
    state: ProxyState;
    pending: number;
    sessionId: string;
    agents?: number;
    agentNames?: string[];
    agentRows?: AgentRow[];
  } {
    this.checkRunningAgents();
    return {
      state: this.state,
      pending: this.pending.size,
      ...(this.state === 'error'
        ? {}
        : agentActivity(this.adapter.items, this.adapter.sub.values())),
      sessionId: this.sessionId(),
    };
  }

  attach(): ProxySnapshot {
    this.touch();
    this.checkRunningAgents();
    const nested: SubagentItem[] = [];
    for (const sub of this.adapter.sub.values())
      for (const it of sub.items.values())
        if (it.kind === 'subagent') nested.push(it);
    return {
      sessionId: this.sessionId(),
      cwd: this.p.cwd,
      harness: 'codex',
      ...(nested.length ? { nestedAgents: structuredClone(nested) } : {}),
      state: this.state,
      ...(this.historyCursor !== null || this.older.size
        ? { earlier: true }
        : {}),
      items: structuredClone([...this.adapter.items.values()]),
      pending: structuredClone(
        [...this.pending.values()].map((e) => e.approval),
      ),
      streamingText: this.adapter.streaming,
      usage: { ...this.usage },
      slashCommands: [...CODEX_SLASH_COMMANDS],
      model: this.model,
      turn: this.turn,
      ...this.queueView(),
      ...(this.errorText !== undefined ? { error: this.errorText } : {}),
      ...(this.objective ? { goal: this.objective } : {}),
      ...(this.warning !== undefined ? { warning: this.warning } : {}),
      choice: { ...this.choice },
      ...(this.defaults
        ? {
            codexMode: this.permission,
            codexFullAccess: this.permission === 'full',
            codexTurnMode: this.turnPermission,
            codexTurnFullAccess: this.turnPermission === 'full',
            codexPermissions: {
              sandbox: this.defaults.sandboxPolicy.type,
              approval:
                typeof this.defaults.approvalPolicy === 'string'
                  ? this.defaults.approvalPolicy
                  : 'granular',
            },
          }
        : {}),
      ...(this.cliVersion !== undefined ? { cliVersion: this.cliVersion } : {}),
      ...(this.turnsUnknown ? { noFork: CODEX_TURNS_UNKNOWN } : {}),
    };
  }

  lastTurnStartedAt(): number | undefined {
    return this.turnStartedAt;
  }

  lastTurnEndedAt(): number | undefined {
    return this.turnEndedAt;
  }

  ping(v?: ViewerReport): void {
    this.touch();
    if (v !== undefined) this.viewers.report(v, this.d.now());
  }

  presence(now: number): Presence {
    return this.viewers.presence(now);
  }

  async shell(command: string) {
    if (!this.app || !this.threadId || this.busy())
      throw new Error('Wait for the current turn to finish.');
    await this.app.call(
      'thread/shellCommand',
      { threadId: this.threadId, command },
      EmptyResultSchema,
    );
  }
  private async goal(app: AppServer, threadId: string, argument: string) {
    if (argument === 'clear') {
      await app.call(
        'thread/goal/clear',
        { threadId, origin: 'user' },
        EmptyResultSchema,
      );
      this.updateGoal(null);
      this.setWarning('Goal cleared.');
      return;
    }
    const params =
      argument === 'pause' || argument === 'resume'
        ? { status: argument === 'pause' ? 'paused' : 'active' }
        : { objective: argument, status: 'active' };
    // goal/set can immediately start a continuation. Record the explicit
    // command first, so compaction can retain it after an older stop request.
    // Injecting history doesn't start a second turn.
    if (argument && params.status === 'active') {
      const text = `/goal ${argument}\nOnce this goal is active, continue working on it. This supersedes earlier requests to stop or pause this goal. Respect any later instructions.`;
      await app.call(
        'thread/inject_items',
        {
          threadId,
          items: [
            {
              type: 'message',
              role: 'user',
              content: [{ type: 'input_text', text }],
            },
          ],
        },
        EmptyResultSchema,
      );
    }
    const { goal } = argument
      ? await app.call(
          'thread/goal/set',
          { threadId, origin: 'user', ...params },
          goalSchema,
        )
      : await app.call('thread/goal/get', { threadId }, goalSchema);
    this.updateGoal(goal?.status === 'active' ? goal.objective : null);
    this.setWarning(
      goal
        ? `Goal · ${goal.status} · ${goal.objective} · ${goal.tokensUsed}${goal.tokenBudget ? ' / ' + String(goal.tokenBudget) : ''} tokens`
        : 'No goal yet. Type /goal followed by an objective.',
    );
  }

  /** Send a message (or /compact, /review); queued while a turn runs. */
  async send(text: string): Promise<{ queued: boolean }> {
    if (text.trim().startsWith('/') && splitFiles(text).files.length)
      throw new Error('Send attachments separately from slash commands.');
    this.touch();
    if (!this.app || this.threadId === undefined)
      throw new Error('CodexSessionProxy not started');
    if (this.state === 'error')
      throw new Error(
        `Session is in an error state: ${this.errorText ?? 'unknown'}`,
      );
    if (/^\/goal(?:\s|$)/.test(text.trim())) {
      // Keep a subsequent pause ordered after both activation calls.
      const { app, threadId } = this;
      const command = this.goalCommands.then(() =>
        this.goal(app, threadId, text.trim().slice(5).trim()),
      );
      this.goalCommands = command.catch(() => undefined);
      await command;
      return { queued: false };
    }
    if (/^\/shell(?:\s|$)/.test(text.trim()))
      throw new Error('Run shell commands from the desktop composer.');
    if (/^\/review(?:\s|$)/.test(text.trim())) reviewTarget(text.trim());
    if (this.busy() || this.queued.length > 0) {
      this.queued.push(text);
      this.publishQueued();
      // A recovered idle queue waits for the next send, never a read.
      this.drain();
      return { queued: true };
    }
    try {
      await this.dispatch(text);
    } catch (e) {
      this.drain();
      throw e;
    }
    return { queued: false };
  }

  /** Keep the entry in place until Codex acknowledges it. While waiting,
   * neither normal turn completion nor Stop can take it a second time. */
  async steerQueued(index: number, token: string): Promise<void> {
    const text = this.queued.entries[index];
    const turnId = this.runningTurnId;
    if (!this.app || !turnId || !text || this.queueView().steerToken !== token)
      throw new Error(
        'The turn or queue changed. Check the queue and try again.',
      );
    if (/^\/(compact|review|goal|shell)(?:\s|$)/.test(text.trim()))
      throw new Error('This command needs its own turn.');
    this.touch();
    const app = this.app;
    const threadId = this.sessionId();
    const request = this.inputs(text).then(async (input) => {
      const steer = (id: string) =>
        app.call(
          'turn/steer',
          { threadId, expectedTurnId: id, input },
          z.object({ turnId: z.literal(id) }),
        );
      try {
        await steer(turnId);
      } catch (error) {
        // A goal can advance to another turn without our receiving the boundary.
        // Only a definite refusal is safe to retry. A timeout may have delivered.
        const mismatch =
          /expected active turn id `([^`]+)` but found `([^`]+)`/i;
        const match = mismatch.exec(errText(error));
        if (match?.[1] !== turnId) throw error;
        const changed = new Error(
          'The active turn changed. Check the queue before trying again.',
        );
        const nextId = match[2];
        const cancelled = () =>
          this.stoppingQueue || this.stoppingTurn || this.app !== app;
        if (!nextId || cancelled()) throw changed;
        const page = await app
          .call(
            'thread/turns/list',
            {
              threadId,
              cursor: null,
              limit: 2,
              sortDirection: 'desc',
              itemsView: 'notLoaded',
            },
            ThreadTurnsListResultSchema,
            { timeoutMs: 3000 },
          )
          .catch((e: unknown) => {
            console.warn(
              '[codex] could not verify active turn after rejected steer',
              errText(e),
            );
            return undefined;
          });
        if (!page) throw changed;
        const latest = page.data.at(0);
        const previous = page.data.at(1);
        if (
          latest?.id !== nextId ||
          latest.status !== 'inProgress' ||
          previous?.id !== turnId ||
          cancelled() ||
          !this.turnActive ||
          this.queued.entries[index] !== text
        )
          throw changed;
        if (this.runningTurnId === turnId && !this.turnOf.has(nextId)) {
          // We missed the start. A snapshot now could undo work already in progress.
          this.turn++;
          this.noSnapshot.add(this.turn);
          this.recordTurn(this.turn, nextId);
          this.turnStartedAt = this.d.now();
          this.publishState();
        }
        if (this.runningTurnId !== nextId) throw changed;
        console.warn('[codex] recovered active turn after rejected steer', {
          turn: this.turn,
        });
        try {
          await steer(nextId);
        } catch (retryError) {
          if (mismatch.test(errText(retryError))) throw changed;
          throw retryError;
        }
      }
      this.queued.steered(index);
    });
    this.steering = request;
    this.publishQueued();
    try {
      await request;
    } finally {
      this.steering = undefined;
      this.publishQueued();
      this.drain();
    }
  }

  answer(approvalId: string, dec: ApprovalDecision): { ok: boolean } {
    this.touch();
    const e = this.pending.get(approvalId);
    if (!e?.settle(dec)) return { ok: false };
    this.removePending(approvalId);
    return { ok: true };
  }

  /** Stop the running turn; pending cards are cancelled and queued messages handed back. */
  async interrupt(): Promise<string[]> {
    this.touch();
    if (this.steering) {
      this.stoppingQueue = true;
      await this.steering.catch(() => undefined);
      this.stoppingQueue = false;
    }
    const back = this.queued.clear();
    if (back.length > 0) this.publishQueued();
    if (this.state === 'idle' && back.length) return back;
    // Requests may arrive after Stop but before turn/completed.
    this.stoppingTurn = this.turnActive || this.dispatching;
    this.cancelPending();
    if (this.dispatching) {
      this.stopAfterDispatch = true;
      return back;
    }
    try {
      await this.interruptRunning();
    } catch (error) {
      console.warn('[codex] interrupt failed', { turn: this.turn });
      if (!back.length) throw error;
      // Return the unsent drafts even if the agent fails to acknowledge Stop.
      this.setWarning(
        'Codex did not confirm the stop request. Try Stop again.',
      );
    }
    return back;
  }

  private async interruptRunning(): Promise<void> {
    const turnId = this.runningTurnId;
    const app = this.app;
    const threadId = this.threadId;
    if (!app || !threadId) return;
    if (!turnId) {
      // Compact returns before the server assigns an id. Remember only this turn.
      if (this.turnActive) this.stopOnStart = this.awaitingStart;
      return;
    }
    await app.call('turn/interrupt', { threadId, turnId }, EmptyResultSchema, {
      timeoutMs: 5000,
    });
    // An acknowledgement is not a completed turn. Repair a lost completion
    // only when the server confirms the same turn reached a terminal state.
    setTimeout(() => {
      if (this.app !== app || this.runningTurnId !== turnId) return;
      void app
        .call(
          'thread/turns/list',
          {
            threadId,
            cursor: null,
            limit: 1,
            sortDirection: 'desc',
            itemsView: 'full',
          },
          ThreadTurnsListResultSchema,
          { timeoutMs: 3000 },
        )
        .then((page) => {
          const saved = page.data.at(0);
          if (
            this.app !== app ||
            this.runningTurnId !== turnId ||
            saved?.id !== turnId ||
            !['interrupted', 'failed', 'completed'].includes(saved.status)
          )
            return;
          console.warn('[codex] recovered missing completion after interrupt', {
            turnId,
          });
          this.onNotification('turn/completed', {
            threadId,
            turn: { id: turnId, status: saved.status, error: saved.error },
          });
          this.recoveredInterrupt = turnId;
        })
        .catch(() => {
          console.warn('[codex] could not verify interrupted turn', { turnId });
        });
    }, 1500);
  }

  private stopDispatchedTurn(): void {
    void this.interruptRunning().catch(() => {
      console.warn('[codex] deferred interrupt failed', { turn: this.turn });
      this.setWarning(
        'Codex did not confirm the stop request. Try Stop again.',
      );
    });
  }

  subagent(toolUseId: string): { items: ChatItem[] } {
    this.touch();
    const sub = this.adapter.sub.get(toolUseId);
    return { items: sub ? structuredClone([...sub.items.values()]) : [] };
  }

  /** Interrupt one sub-agent thread's running turn; ok false when it is not running here. */
  async stopSubagent(toolUseId: string): Promise<{ ok: boolean }> {
    this.touch();
    const card = this.findCard(toolUseId);
    const thread = card?.agentId;
    const turnId = thread !== undefined ? this.subTurns.get(thread) : undefined;
    if (
      card?.status !== 'running' ||
      thread === this.threadId ||
      thread === undefined ||
      turnId === undefined ||
      !this.app
    )
      return { ok: false };
    await this.app.call(
      'turn/interrupt',
      { threadId: thread, turnId },
      EmptyResultSchema,
    );
    return { ok: true };
  }

  private findCard(id: string): SubagentItem | undefined {
    const main = this.adapter.items.get(id);
    if (main?.kind === 'subagent') return main;
    for (const sub of this.adapter.sub.values()) {
      const it = sub.items.get(id);
      if (it?.kind === 'subagent') return it;
    }
    return undefined;
  }

  setFullAccess(enabled: boolean): void {
    this.setPermission(enabled ? 'full' : 'configured');
  }

  setPermission(mode: CodexPermission): void {
    if (!this.defaults)
      throw new Error('Codex did not report its configured permissions.');
    if (
      this.queued.length &&
      mode !== this.permission &&
      !(this.permission === 'full' && mode === 'configured')
    )
      throw new Error(
        'Wait for queued messages to start before changing permissions.',
      );
    this.permission = mode;
    this.d.emit({
      type: 'meta',
      model: this.model,
      slashCommands: [...CODEX_SLASH_COMMANDS],
      codexMode: mode,
      codexFullAccess: mode === 'full',
    });
  }

  async setModel(model: string): Promise<void> {
    await this.setChoice({ ...this.choice, model });
  }

  /** Keep a pick; it goes on the next turn/start (no restart, nothing pending). */
  setChoice(
    next: SessionChoice,
  ): Promise<{ choice: SessionChoice; refused?: string }> {
    const run = this.choiceChain.then(() => this.applyChoice(next));
    this.choiceChain = run.catch(() => undefined);
    return run;
  }

  private async applyChoice(
    next: SessionChoice,
  ): Promise<{ choice: SessionChoice; refused?: string }> {
    this.touch();
    // Ultracode is Claude-only (ruling 6).
    const { ultracode: _u, ...rest } = next;
    void _u;
    const options = await this.models().catch(() => []);
    const option =
      rest.model !== undefined
        ? options.find((o) => o.value === rest.model)
        : options.find((o) => o.value === this.model);
    const applied = fitChoice(rest, option);
    this.choice = applied;
    if (applied.model !== undefined) this.model = applied.model;
    this.d.emit({
      type: 'meta',
      slashCommands: [...CODEX_SLASH_COMMANDS],
      model: this.model,
      choice: { ...applied },
      modelPending: null,
    });
    try {
      await this.d.saveChoice?.(this.sessionId(), applied);
    } catch (e) {
      console.error('CodexSessionProxy: saving the model pick failed', e);
      this.setWarning(
        'The model pick applies to this session now but could not be saved, so it will not survive a restart.',
      );
    }
    return { choice: applied };
  }

  private async inputs(text: string) {
    if (splitFiles(text).files.length) await this.models().catch(() => []);
    const input = codexInput(
      text,
      this.sessionId(),
      this.inputModalities.get(this.model),
    );
    const name = /^\$([\w-]+)(?:\s|$)/.exec(text)?.[1];
    if (!name) return input;
    const skill = (await this.agentSettings({ section: 'skills' })).find(
      (s) => s.name === name && s.enabled !== false,
    );
    return skill?.path
      ? [...input, { type: 'skill', name, path: skill.path }]
      : input;
  }
  async agentSettings(request: SettingsRequest): Promise<SettingRow[]> {
    if (!this.app) throw new Error('Codex is not running.');
    return codexSettings(this.app, this.p.cwd, request, this.threadId);
  }

  /** The models Codex offers, with the efforts each takes (model/list). */
  models(): Promise<ModelOption[]> {
    if (this.modelList) return this.modelList;
    const run = this.loadModels();
    this.modelList = run;
    run.catch(() => {
      if (this.modelList === run) this.modelList = undefined;
    });
    return run;
  }

  private async loadModels(): Promise<ModelOption[]> {
    const app = this.app;
    if (!app) return [];
    const out: ModelOption[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MODEL_PAGES; page++) {
      const r = await app.call(
        'model/list',
        cursor !== undefined ? { cursor } : {},
        ModelListResultSchema,
      );
      for (const m of r.data) {
        if (m.inputModalities) {
          this.inputModalities.set(m.id, m.inputModalities);
          if (m.model) this.inputModalities.set(m.model, m.inputModalities);
        }
        if (m.hidden === true) continue;
        out.push({
          value: m.id,
          displayName: m.displayName ?? m.id,
          ...(m.description ? { description: m.description } : {}),
          ...(m.model !== undefined && m.model !== m.id
            ? { resolvedModel: m.model }
            : {}),
          effortLevels: m.supportedReasoningEfforts
            .map((e) => e.reasoningEffort)
            .filter(isEffort),
        });
      }
      if (!r.nextCursor) break;
      cursor = r.nextCursor;
    }
    return out;
  }

  /** A new thread with this one's history through our turn `turn` (inclusive). */
  async fork(turn: number): Promise<{ sessionId: string }> {
    this.touch();
    if (!this.app || this.threadId === undefined)
      throw new Error('CodexSessionProxy not started');
    if (this.turnsUnknown) throw new Error(CODEX_TURNS_UNKNOWN);
    const lastTurnId = this.codexTurnId(turn);
    if (lastTurnId === undefined)
      throw new Error(`Turn ${String(turn)} is not part of this session`);
    if (lastTurnId === this.runningTurnId)
      throw new Error('Cannot fork from a turn that is still running');
    const r = await this.app.call(
      'thread/fork',
      { threadId: this.threadId, lastTurnId, excludeTurns: true },
      ThreadSessionResultSchema,
    );
    return { sessionId: r.thread.id };
  }

  private assertIdle(what: string): void {
    if (
      this.busy() ||
      this.queued.length > 0 ||
      this.state === 'running' ||
      this.state === 'needs_you'
    )
      throw new Error(`Cannot ${what} while a turn is in progress`);
  }

  async undoTurn(turn: number): Promise<UndoResult> {
    this.touch();
    this.assertIdle('undo');
    if (this.turnsUnknown) throw new Error(CODEX_TURNS_UNKNOWN);
    return this.d.restore(this.sessionId(), turn);
  }

  undoPreview(turn: number): Promise<UndoPreview> {
    if (this.turnsUnknown)
      return Promise.reject(new Error(CODEX_TURNS_UNKNOWN));
    return this.d.undoPreview(this.sessionId(), turn);
  }

  listRecoveries(): Promise<RecoveryPoint[]> {
    return this.d.listRecoveries(this.sessionId());
  }

  async restoreRecovery(ref: string): Promise<UndoResult> {
    this.touch();
    this.assertIdle('restore files');
    return this.d.restoreRecovery(this.sessionId(), ref);
  }

  shouldExit(now: number): boolean {
    if (this.state === 'error')
      return this.errorAt !== undefined && now - this.errorAt >= ERROR_EXIT_MS;
    if (
      this.state !== 'idle' ||
      this.busy() ||
      this.queued.length > 0 ||
      this.pending.size > 0
    )
      return false;
    const limit = this.hasRunningSubagent()
      ? SUBAGENT_IDLE_CEILING_MS
      : IDLE_STOP_MS;
    return now - this.lastTouch >= limit;
  }

  /** Close the app-server (the task exits right after). */
  async close(): Promise<void> {
    if (!this.drainingForUpgrade) {
      this.stoppingTurn = true;
      this.cancelPending();
    }
    await this.app?.close();
  }

  setWarning(text: string): void {
    this.warning = text;
    this.d.emit({ type: 'warning', text });
  }

  // ---------- internals: turns ----------

  // Child notifications can be lost or overtaken by a late interaction.
  // Idle parents can have real background work, so ask Codex for the latest
  // child turn without loading its transcript or blocking attach/status.
  private checkRunningAgents() {
    const app = this.app;
    const now = this.d.now();
    if (
      !app ||
      this.state !== 'idle' ||
      this.turnActive ||
      this.checkingAgents ||
      !this.adapter.subThreads.size ||
      now < this.nextAgentCheck
    )
      return;
    this.nextAgentCheck = now + 30000;
    const stillIdle = () =>
      this.app === app && this.state === 'idle' && !this.turnActive;
    const pending = [...this.adapter.subThreads];
    const check = async () => {
      for (const [threadId, id] of pending) {
        if (!stillIdle()) return;
        const card = this.findCard(id);
        if (card?.status !== 'running' || threadId === this.threadId) continue;
        const liveTurn = this.subTurns.get(threadId);
        try {
          const page = await app.call(
            'thread/turns/list',
            {
              threadId,
              cursor: null,
              limit: 1,
              sortDirection: 'desc',
              itemsView: 'notLoaded',
            },
            ThreadTurnsListResultSchema,
            { timeoutMs: 3000 },
          );
          const turn = page.data.at(0);
          if (
            !turn ||
            !['completed', 'failed', 'interrupted'].includes(turn.status) ||
            !stillIdle() ||
            this.findCard(id) !== card ||
            this.subTurns.get(threadId) !== liveTurn ||
            (liveTurn && turn.id !== liveTurn)
          )
            continue;
          this.onNotification('turn/completed', { threadId, turn });
        } catch (e) {
          console.warn(
            '[codex] could not check background agent status',
            threadId,
            errText(e),
          );
        }
      }
    };
    this.checkingAgents = true;
    void check().finally(() => {
      this.checkingAgents = false;
    });
  }

  private hasRunningSubagent(): boolean {
    const running = (items: Map<string, ChatItem>): boolean =>
      [...items.values()].some(
        (i) => i.kind === 'subagent' && i.status === 'running',
      );
    if (running(this.adapter.items)) return true;
    for (const sub of this.adapter.sub.values())
      if (running(sub.items)) return true;
    return false;
  }

  private busy(): boolean {
    return (
      this.turnActive ||
      this.dispatching ||
      this.pending.size > 0 ||
      this.steering !== undefined
    );
  }

  private touch(): void {
    this.lastTouch = this.d.now();
  }

  private queueView(): Pick<ProxySnapshot, 'queued' | 'steerToken'> {
    const queued =
      this.dispatchingText !== null
        ? [this.dispatchingText, ...this.queued.entries]
        : [...this.queued.entries];
    if (
      !this.runningTurnId ||
      this.dispatching ||
      this.steering ||
      !this.turnActive ||
      !queued.length
    )
      return { queued };
    return {
      queued,
      steerToken: `${this.runningTurnId}/${this.queueRevision}`,
    };
  }

  editQueue(req: QueueEdit) {
    if (this.dispatching || this.steering || this.stoppingQueue)
      throw new Error('A message is being sent. Try again.');
    this.queued.edit(req);
    this.publishQueued();
  }
  private publishQueued(): void {
    this.queueRevision++;
    this.d.emit({ type: 'queued', ...this.queueView() });
  }

  /** Snapshot turn n+1, then start it in Codex (a message, /compact or /review). */
  private async dispatch(text: string): Promise<void> {
    const app = this.app;
    const threadId = this.threadId;
    if (!app || threadId === undefined) throw new Error('not started');
    // Lock the policy before snapshotting so later changes only affect future turns.
    const permission = this.permission;
    this.turnPermission = permission;
    this.stoppingTurn = false;
    this.dispatching = true;
    this.ending = null;
    this.dispatchingText = text;
    this.publishState();
    const n = this.turn + 1;
    try {
      // Unknown turn numbers: n may name an earlier turn's ref, so no snapshot.
      const ok = this.turnsUnknown
        ? false
        : await this.d.snapshot(threadId, n).catch((e: unknown) => {
            console.warn('CodexSessionProxy: snapshot failed', e);
            return false;
          });
      if (!ok) this.noSnapshot.add(n);
      // A removed attachment must leave its message recoverable on disk.
      const prepared = splitFiles(text).files.length
        ? await this.inputs(text)
        : undefined;
      this.queued.commit();
      this.turn = n;
      this.awaitingStart = n;
      this.turnStartedAt = this.d.now();
      this.turnActive = true;
      this.dispatchingText = null;
      this.publishQueued();
      try {
        const turnId = await this.startTurn(
          app,
          threadId,
          text,
          permission,
          prepared,
        );
        if (turnId !== undefined) this.recordTurn(n, turnId);
        // /compact's reply names no turn: its turn/started (maybe still coming) is n.
        if (this.codexTurnId(n) !== undefined && this.awaitingStart === n)
          this.awaitingStart = undefined;
      } catch (e) {
        if (this.awaitingStart === n) this.awaitingStart = undefined;
        // No Codex turn exists for n: give the number back so n stays index + 1.
        if (this.codexTurnId(n) === undefined) {
          this.turn = n - 1;
          this.turnActive = false;
        }
        throw e;
      }
      if (this.stopAfterDispatch) this.stopDispatchedTurn();
    } finally {
      this.dispatching = false;
      if (this.queued.length) this.publishQueued();
      this.stopAfterDispatch = false;
      if (this.dispatchingText !== null) {
        this.dispatchingText = null;
        this.publishQueued();
      }
      this.publishState();
    }
  }

  /** The Codex request that starts the turn; its turn id when the reply names one. */
  private async startTurn(
    app: AppServer,
    threadId: string,
    text: string,
    permission: CodexPermission,
    prepared?: Awaited<ReturnType<CodexSessionProxy['inputs']>>,
  ): Promise<string | undefined> {
    const cmd = text.trim();
    // Codex retains turn overrides. Slash commands cannot carry a policy, so
    // never let one inherit full access after the user switched back.
    if (
      permission !== this.appliedPermission &&
      (/^\/review(?:\s|$)/.test(cmd) || cmd === '/compact')
    )
      throw new Error(
        'Send a regular message to restore the selected permissions before using this command.',
      );
    if (cmd === '/compact') {
      await app.call('thread/compact/start', { threadId }, EmptyResultSchema);
      return undefined; // the id arrives with turn/started
    }
    if (/^\/review(?:\s|$)/.test(cmd)) {
      const r = await app.call(
        'review/start',
        { threadId, target: reviewTarget(cmd) },
        ReviewStartResultSchema,
      );
      return r.turn.id;
    }
    // A failed call may still have reached Codex. Require a successful
    // regular turn before inheriting its policy for a slash command.
    const policy =
      permission !== 'configured'
        ? codexOverride(permission)
        : this.appliedPermission !== 'configured'
          ? this.defaults
          : {};
    this.appliedPermission = null;
    const r = await app.call(
      'turn/start',
      {
        threadId,
        ...policy,
        input: prepared ?? (await this.inputs(text)),
        // The pick goes on every turn, so a change applies with no restart (ruling 6).
        ...(this.choice.model !== undefined
          ? { model: this.choice.model }
          : {}),
        ...(this.choice.effort !== undefined
          ? { effort: this.choice.effort }
          : {}),
      },
      TurnStartResultSchema,
    );
    this.appliedPermission = permission;
    return r.turn.id;
  }

  private recordTurn(n: number, turnId: string): void {
    if (this.turnOf.has(turnId)) return;
    this.turnIds[n - 1] = turnId;
    this.turnOf.set(turnId, n);
    this.runningTurnId = turnId;
  }

  /** A main-thread turn started: ours (awaited) or one Codex began by itself. */
  private onTurnStarted(turnId: string): void {
    // The start RPC or history already recorded it. A delayed duplicate
    // must never replace a newer running turn or resurrect a completed one.
    if (this.turnOf.has(turnId)) return;
    if (this.awaitingStart !== undefined) {
      this.recordTurn(this.awaitingStart, turnId);
      if (this.stopOnStart === this.awaitingStart) {
        this.stopOnStart = undefined;
        this.stopDispatchedTurn();
      }
      this.awaitingStart = undefined;
      return;
    }
    this.stoppingTurn = false;
    // Codex started a turn by itself: number it n+1 and snapshot it like a sent one.
    const n = this.turn + 1;
    this.turn = n;
    this.recordTurn(n, turnId);
    this.turnStartedAt = this.d.now();
    this.turnActive = true;
    const after = this.ending ?? Promise.resolve();
    this.ending = null;
    const threadId = this.sessionId();
    if (this.turnsUnknown) {
      this.noSnapshot.add(n);
      this.publishState();
      return;
    }
    this.ownTurnSnapshots.set(
      n,
      after
        .then(() => this.d.snapshot(threadId, n))
        .then(
          (ok) => {
            if (!ok) this.noSnapshot.add(n);
          },
          (e: unknown) => {
            console.warn('CodexSessionProxy: snapshot failed', e);
            this.noSnapshot.add(n);
          },
        ),
    );
    this.publishState();
  }

  // A completed turn can arrive without either message notification. Only
  // consult history for incomplete turns, and never replay another turn.
  private async recoverMessages(n: number, id: string) {
    const { app, threadId } = this;
    if (!app || !threadId) return;
    let user = false,
      assistant = false;
    for (const row of this.adapter.items.values()) {
      if (row.turn !== n) continue;
      if (row.kind === 'user') user = true;
      if (row.kind === 'assistant') assistant = true;
    }
    if (user && assistant) return;
    try {
      const page = await app.call(
        'thread/turns/list',
        {
          threadId,
          cursor: null,
          limit: 1,
          sortDirection: 'desc',
          itemsView: 'full',
        },
        ThreadTurnsListResultSchema,
        { timeoutMs: 3000 },
      );
      const saved = page.data.at(0);
      if (saved?.id !== id || this.turn !== n || this.app !== app) return;
      for (const item of saved.items) {
        if (item.type !== 'userMessage' && item.type !== 'agentMessage')
          continue;
        if (!this.adapter.items.has(item.id))
          this.reduce({
            method: 'item/completed',
            params: { threadId, turnId: id, item },
          });
      }
    } catch (e) {
      console.warn('CodexSessionProxy: could not recover turn messages', e);
    }
  }

  /** Record the end of turn n, add its turn-end row, then let the next message go. */
  private async finishTurn(n: number, completed?: string): Promise<void> {
    try {
      if (completed) await this.recoverMessages(n, completed);
      const own = this.ownTurnSnapshots.get(n);
      if (own !== undefined) {
        this.ownTurnSnapshots.delete(n);
        await own;
      }
      const paths = this.noSnapshot.has(n)
        ? null
        : await this.d.snapshotEnd(this.sessionId(), n).catch((e: unknown) => {
            console.warn('CodexSessionProxy: end snapshot failed', e);
            return null;
          });
      const row: ChatItem = {
        ...turnEndItem(n, paths ?? turnPaths(this.adapter, n)),
        ...(this.noSnapshot.has(n) ? { undoable: false } : {}),
      };
      const items = new Map(this.adapter.items);
      items.set(row.id, row);
      this.adapter = { ...this.adapter, items };
      this.d.emit({ type: 'items', items: [row] });
    } catch (e) {
      console.warn('CodexSessionProxy: recording the turn end failed', e);
    } finally {
      if (this.turn === n) this.turnActive = false;
      this.turnEndedAt = this.d.now();
      this.touch();
      this.publishState();
      this.drain();
      this.nextAgentCheck = 0;
      this.checkRunningAgents();
    }
  }

  private drainingForUpgrade = false;
  async prepareUpgrade(): Promise<void> {
    this.drainingForUpgrade = true;
    // The retiring task no longer accepts answers. Leave interactive requests for resume.
    while (this.busy() && !this.pending.size && this.state !== 'error')
      await new Promise<void>((resolve) => setTimeout(resolve, 250));
  }

  private drain(): void {
    if (this.drainingForUpgrade) return;
    if (this.stoppingQueue || this.busy() || this.state === 'error') return;
    const next = this.queued.prepare();
    if (next === undefined) return;
    this.dispatch(next).catch((e: unknown) => {
      if (this.queued.rollback()) {
        this.publishQueued();
        this.setWarning(
          'Could not prepare the next message. It remains queued.',
        );
        return;
      }
      this.setWarning(
        `A queued message could not be sent (${errText(e)}): ${next}`,
      );
      this.drain();
    });
  }

  // ---------- internals: notifications ----------

  private readonly unmapped = messageDiagnostics('codex');
  private onNotification(method: string, params: unknown): void {
    this.touch();
    if (method === 'thread/goal/updated' || method === 'thread/goal/cleared') {
      const thread = z.object({ threadId: z.string() }).safeParse(params);
      if (thread.data?.threadId !== this.threadId || !this.threadId) return;
      if (method === 'thread/goal/cleared') this.updateGoal(null);
      else {
        const result = goalSchema.safeParse(params);
        if (result.success) {
          const { goal } = result.data;
          this.updateGoal(goal?.status === 'active' ? goal.objective : null);
        }
      }
      return;
    }
    const note = parseNotification(method, params);
    if (note === null) {
      if (/^(item|turn|thread)\//.test(method) && !method.endsWith('/delta'))
        this.unmapped(method, this.cliVersion, this.turn, params);
      return;
    }
    if (
      (note.method === 'item/completed' || note.method === 'item/started') &&
      note.params.item.type === 'other'
    ) {
      this.unmapped(
        note.params.item.rawType,
        this.cliVersion,
        this.turn,
        note.params.item.raw,
      );
    }
    const main = noteThread(note) === this.threadId;
    if (note.method === 'serverRequest/resolved') {
      this.resolvedElsewhere(note.params.requestId);
      return;
    }
    if (note.method === 'turn/started') {
      if (main) {
        this.onTurnStarted(note.params.turn.id);
        if (this.queued.length) this.publishQueued();
      } else this.subTurns.set(note.params.threadId, note.params.turn.id);
    }
    if (
      main &&
      note.method === 'turn/completed' &&
      this.recoveredInterrupt === note.params.turn.id
    )
      return;
    if (note.method === 'turn/completed' && !main) {
      const current = this.subTurns.get(note.params.threadId);
      // A delayed end for a previous turn must not retire a resumed agent.
      if (current !== undefined && current !== note.params.turn.id) return;
      this.subTurns.delete(note.params.threadId);
    }
    this.reduce(note);
    if (note.method === 'turn/completed' && main) {
      const n = this.turnOf.get(note.params.turn.id) ?? this.turn;
      if (n === this.turn && note.params.turn.status === 'interrupted') {
        this.subTurns.clear();
        this.stoppingTurn = true;
        this.cancelPending();
      }
      if (this.runningTurnId === note.params.turn.id)
        this.runningTurnId = undefined;
      if (this.queued.length) this.publishQueued();
      const ending = this.finishTurn(
        n,
        note.params.turn.status === 'completed'
          ? note.params.turn.id
          : undefined,
      );
      this.ending = ending;
      void ending.finally(() => {
        if (this.ending === ending) this.ending = null;
      });
    }
  }

  private clearRetry(): void {
    if (!this.warning?.startsWith(CODEX_RETRY_PREFIX)) return;
    this.warning = undefined;
    this.d.emit({ type: 'warning', text: '' });
  }

  private reduce(note: CodexNotification): void {
    const turnId = noteTurn(note);
    const turn =
      (turnId !== undefined ? this.turnOf.get(turnId) : undefined) ?? this.turn;
    const r = reduceCodexNotification(this.adapter, note, {
      turn,
      now: this.d.now(),
      cwd: this.p.cwd,
    });
    this.adapter = r.state;
    if (
      note.method === 'turn/completed' ||
      r.events.some(
        (e) => e.type === 'items' || (e.type === 'streaming' && e.text),
      )
    )
      this.clearRetry();
    for (const e of r.events) {
      if (e.type === 'usage') this.usage = { ...this.usage, ...e.usage };
      else if (e.type === 'warning') {
        // A delayed transport error may arrive after the turn has already ended.
        if (e.text.startsWith(CODEX_RETRY_PREFIX) && this.state !== 'running')
          continue;
        this.warning = e.text;
      }
      this.d.emit(e);
    }
  }

  // ---------- internals: server requests ----------

  private registerServerRequests(app: AppServer): void {
    app.onServerRequest('item/tool/call', async (raw, id) => {
      const parsed = ToolCall.safeParse(raw);
      const tool = parsed.success
        ? this.tools.find((t) => t.name === parsed.data.tool)
        : undefined;
      if (!parsed.success || !tool || parsed.data.threadId !== this.threadId) {
        const text =
          'Codex requested a dynamic tool that this host has not registered.';
        this.setWarning(text);
        return toolResponse(false, text);
      }
      const input = JSON.stringify(parsed.data.arguments);
      if (input.length > 16000)
        return toolResponse(false, 'Tool input is too large to review.');
      const allowed = await this.ask<boolean>(id, {
        toolName: 'Local tool · ' + tool.name,
        input: {
          command: tool.executable,
          cwd: this.p.cwd,
          description:
            'Runs outside the sandbox with your computer permissions. Sends stdout to Codex.',
          stdin: cleanInput(parsed.data.arguments),
        },
        canAlwaysAllow: false,
        cancelled: false,
        answer: (dec) => dec.behavior === 'allow',
      });
      return allowed
        ? runTool(tool.executable, input, this.p.cwd)
        : toolResponse(false, 'Tool declined.');
    });
    const methods: CodexServerRequest['method'][] = [
      'item/commandExecution/requestApproval',
      'item/fileChange/requestApproval',
      'item/permissions/requestApproval',
      'item/tool/requestUserInput',
      'mcpServer/elicitation/request',
      'execCommandApproval',
      'applyPatchApproval',
    ];
    for (const method of methods)
      app.onServerRequest(method, (params, id) =>
        this.onServerRequest(method, params, id),
      );
  }

  private onServerRequest(
    method: string,
    params: unknown,
    id: RequestId,
  ): Promise<unknown> {
    this.touch();
    const req = parseServerRequest(method, params);
    if (req === null) {
      console.error('CodexSessionProxy: unreadable server request', method);
      return Promise.reject(new Error(`unreadable ${method} request`));
    }
    switch (req.method) {
      case 'item/commandExecution/requestApproval': {
        const p = req.params;
        return this.ask<ApprovalResponse>(id, {
          toolName: 'Bash',
          input: {
            command: unwrapShell(p.command ?? ''),
            ...(p.environmentId ? { environment: p.environmentId } : {}),
            ...(p.kind ? { action: p.kind } : {}),
            ...(p.commandActions ? { commandActions: p.commandActions } : {}),
            ...(p.command && p.command !== unwrapShell(p.command)
              ? { originalCommand: p.command }
              : {}),
            ...(p.networkApprovalContext
              ? { network: p.networkApprovalContext }
              : {}),
            ...(p.proposedExecpolicyAmendment
              ? { proposedExecpolicyAmendment: p.proposedExecpolicyAmendment }
              : {}),
            ...(p.proposedNetworkPolicyAmendments
              ? {
                  proposedNetworkPolicyAmendments:
                    p.proposedNetworkPolicyAmendments,
                }
              : {}),
            ...(p.additionalPermissions
              ? { additionalPermissions: p.additionalPermissions }
              : {}),
            ...(p.cwd ? { cwd: p.cwd } : {}),
            ...(p.reason ? { description: p.reason, reason: p.reason } : {}),
          },
          canAlwaysAllow:
            p.availableDecisions?.includes('acceptForSession') ?? true,
          answer: itemDecision,
          cancelled: { decision: 'cancel' },
        });
      }
      case 'item/fileChange/requestApproval':
        return this.ask<ApprovalResponse>(id, {
          ...this.fileApproval(req.params),
          canAlwaysAllow: true,
          answer: itemDecision,
          cancelled: { decision: 'cancel' },
        });
      case 'item/permissions/requestApproval':
        return this.askPermissions(id, req.params);
      case 'item/tool/requestUserInput':
        return this.askQuestions(id, req.params);
      case 'mcpServer/elicitation/request':
        return this.askElicitation(id, req.params);
      case 'execCommandApproval': {
        const p = req.params;
        return this.ask<LegacyApprovalResponse>(id, {
          toolName: 'Bash',
          input: {
            command: unwrapShell(p.command.join(' ')),
            ...(p.cwd ? { cwd: p.cwd } : {}),
            ...(p.reason ? { description: p.reason, reason: p.reason } : {}),
          },
          canAlwaysAllow: true,
          answer: legacyDecision,
          cancelled: { decision: 'abort' },
        });
      }
      case 'applyPatchApproval': {
        const p = req.params;
        const files = Object.keys(p.fileChanges);
        return this.ask<LegacyApprovalResponse>(id, {
          toolName: 'Edit',
          input: {
            file_path: files[0] ?? '',
            paths: files,
            ...(p.reason ? { reason: p.reason } : {}),
          },
          canAlwaysAllow: true,
          answer: legacyDecision,
          cancelled: { decision: 'abort' },
        });
      }
    }
  }

  /** The Edit card of a file approval: the paths come from the fileChange item already shown. */
  private fileApproval(
    p: ServerRequestParams<'item/fileChange/requestApproval'>,
  ): {
    toolName: string;
    input: Record<string, unknown>;
  } {
    let item: ChatItem | undefined = this.adapter.items.get(p.itemId);
    if (item === undefined)
      for (const sub of this.adapter.sub.values()) {
        item = sub.items.get(p.itemId);
        if (item !== undefined) break;
      }
    const extra = {
      ...(p.reason ? { reason: p.reason } : {}),
      ...(p.grantRoot ? { grantRoot: p.grantRoot } : {}),
    };
    if (item?.kind === 'tool')
      return {
        toolName: item.name,
        input: { ...item.input, paths: item.paths, ...extra },
      };
    return {
      toolName: 'Edit',
      input: { file_path: p.grantRoot ?? '', ...extra },
    };
  }

  private askPermissions(
    id: RequestId,
    p: ServerRequestParams<'item/permissions/requestApproval'>,
  ): Promise<PermissionsApprovalResponse> {
    const asked = p.permissions;
    // Approve grants exactly what was asked, as received; a null member is left out.
    const granted: Record<string, unknown> = Object.fromEntries(
      Object.entries(asked).filter(([, v]) => v !== null && v !== undefined),
    );
    const paths = permissionPaths(asked);
    return this.ask<PermissionsApprovalResponse>(id, {
      toolName: 'Permissions',
      input: {
        ...(p.reason ? { description: p.reason, reason: p.reason } : {}),
        ...(asked.network?.enabled === true ? { network: true } : {}),
        ...(paths.read.length > 0 ? { read: paths.read } : {}),
        ...(paths.write.length > 0 ? { write: paths.write } : {}),
        ...(paths.deny.length > 0 ? { deny: paths.deny } : {}),
        ...(paths.other.length > 0 ? { other: paths.other } : {}),
        ...(p.cwd ? { cwd: p.cwd } : {}),
      },
      canAlwaysAllow: true,
      answer: (dec) =>
        dec.behavior === 'deny'
          ? { permissions: {}, scope: 'turn' }
          : {
              permissions: granted,
              scope: dec.always === true ? 'session' : 'turn',
            },
      cancelled: { permissions: {}, scope: 'turn' },
    });
  }

  /**
   * requestUserInput as the AskUserQuestion card. The card answers by question
   * text; we map back to Codex's question ids. A secret question is flagged
   * for a password field and its answer only ever goes to Codex.
   */
  private askQuestions(
    id: RequestId,
    p: ServerRequestParams<'item/tool/requestUserInput'>,
  ): Promise<RequestUserInputResponse> {
    const questions = p.questions.map((q) => ({
      question: q.question || q.header || q.id,
      ...(q.header ? { header: q.header } : {}),
      options: (q.options ?? []).map((o) => ({
        label: o.label,
        ...(o.description ? { description: o.description } : {}),
      })),
      multiSelect: false,
      ...(q.isSecret ? { secret: true } : {}),
    }));
    return this.ask<RequestUserInputResponse>(id, {
      toolName: 'AskUserQuestion',
      input: { questions },
      canAlwaysAllow: false,
      answer: (dec) => {
        if (dec.behavior === 'deny') return { answers: {} };
        const given = dec.answers ?? {};
        const out: RequestUserInputResponse['answers'] = {};
        p.questions.forEach((q, i) => {
          const text = questions[i]?.question ?? q.id;
          const a = Object.hasOwn(given, text) ? given[text] : undefined;
          if (a !== undefined && a !== '') out[q.id] = { answers: [a] };
        });
        return { answers: out };
      },
      // Every question needs an answer, else the card stays.
      accepts: (dec) =>
        dec.behavior === 'deny' ||
        questions.every((q) => {
          const a = dec.answers?.[q.question];
          return a !== undefined && a !== '';
        }),
      cancelled: { answers: {} },
    });
  }

  /** Ruling 5: an MCP elicitation asking no fields is an Allow / Deny card; one with fields is declined. */
  private askElicitation(
    id: RequestId,
    p: ServerRequestParams<'mcpServer/elicitation/request'>,
  ): Promise<ElicitationResponse> {
    const decline: ElicitationResponse = {
      action: 'decline',
      content: null,
      _meta: null,
    };
    const isUrl = p.mode === 'url';
    if (isUrl && !safeAuthUrl(p.url)) {
      this.setWarning(
        `${p.serverName} sent an invalid sign-in URL. The request was declined.`,
      );
      return Promise.resolve(decline);
    }
    return this.ask<ElicitationResponse>(id, {
      toolName: `mcp__${p.serverName}`,
      elicitation: {
        schema: isUrl ? {} : (p.requestedSchema ?? {}),
        url: isUrl ? p.url : undefined,
      },
      accepts: (dec) =>
        dec.behavior === 'deny' ||
        isUrl ||
        formContent(p.requestedSchema, dec.answers) !== null,
      input: {
        description: p.message,
        ...(isUrl && p.url !== undefined ? { url: p.url } : {}),
      },
      canAlwaysAllow: false,
      answer: (dec) =>
        dec.behavior === 'deny'
          ? decline
          : {
              action: 'accept',
              content: isUrl
                ? null
                : formContent(p.requestedSchema, dec.answers),
              _meta: null,
            },
      cancelled: { action: 'cancel', content: null, _meta: null },
    });
  }

  /** Show a card and wait for its answer (or a cancel). */
  private ask<R>(
    requestId: RequestId,
    o: {
      toolName: string;
      input: Record<string, unknown>;
      canAlwaysAllow: boolean;
      elicitation?: PendingApproval['elicitation'];
      cancelled: R;
      answer: (dec: ApprovalDecision) => R;
      accepts?: (dec: ApprovalDecision) => boolean;
    },
  ): Promise<R> {
    const id = `codex-${String(requestId)}`;
    return new Promise<R>((resolve) => {
      if (this.stoppingTurn || this.state === 'error') {
        resolve(o.cancelled);
        return;
      }
      const timer = o.elicitation
        ? setTimeout(() => {
            this.resolvedElsewhere(requestId);
            this.setWarning('MCP request expired. Ask the agent to retry.');
          }, 10 * 60_000)
        : undefined;
      const entry: PendingEntry = {
        requestId,
        approval: {
          id,
          toolName: o.toolName,
          input: o.input,
          askedAt: this.d.now(),
          canAlwaysAllow: o.canAlwaysAllow,
          ...(o.elicitation ? { elicitation: o.elicitation } : {}),
        },
        settle: (dec) => {
          if (dec.behavior === 'allow' && dec.always && !o.canAlwaysAllow)
            return false;
          if (o.accepts && !o.accepts(dec)) return false;
          clearTimeout(timer);
          resolve(o.answer(dec));
          return true;
        },
        cancel: () => {
          clearTimeout(timer);
          resolve(o.cancelled);
        },
      };
      this.pending.set(id, entry);
      this.publishPending();
      this.publishState();
    });
  }

  /** Codex says a request was answered (another client, a timeout, the turn ending). */
  private resolvedElsewhere(requestId: RequestId): void {
    for (const [id, e] of this.pending)
      if (e.requestId === requestId) {
        this.pending.delete(id);
        e.cancel();
        this.publishPending();
        this.publishState();
        this.drain();
        return;
      }
  }

  private removePending(id: string): void {
    this.pending.delete(id);
    this.publishPending();
    this.publishState();
    this.drain();
  }

  private cancelPending(): void {
    if (this.pending.size === 0) return;
    const gone = [...this.pending.values()];
    this.pending.clear();
    for (const e of gone) e.cancel();
    this.publishPending();
    this.publishState();
  }

  private publishPending(): void {
    this.d.emit({
      type: 'pending',
      pending: [...this.pending.values()].map((e) => e.approval),
    });
  }

  private computeState(): ProxyState {
    if (this.state === 'error') return 'error';
    if (this.state === 'starting') return 'starting';
    if (this.pending.size > 0) return 'needs_you';
    return this.turnActive || this.dispatching ? 'running' : 'idle';
  }

  private publishState(): void {
    this.viewers.pending(this.pending.size, this.d.now());
    this.state = this.computeState();
    if (this.state !== 'running') this.clearRetry();
    const key = `${this.turnPermission}:${this.state}:${this.pending.size}:${this.errorText ?? ''}`;
    if (key === this.lastTask) return;
    this.lastTask = key;
    this.d.emit({
      type: 'state',
      state: this.state,
      ...(this.defaults
        ? {
            codexTurnMode: this.turnPermission,
            codexTurnFullAccess: this.turnPermission === 'full',
          }
        : {}),
      ...(this.errorText !== undefined ? { error: this.errorText } : {}),
    });
    this.d.setTaskSnapshot({
      state: this.state,
      pending: this.pending.size,
      ...(this.threadId ? { taskAlias: this.threadId } : {}),
    });
  }

  // ---------- internals: the app-server died ----------

  private onExit(code: number | null, stderrTail: string): void {
    const lines = stderrTail.trim().split('\n').filter(Boolean);
    const tail = lines.slice(-STDERR_LINES).join('\n');
    this.fail(
      `Codex stopped (exit code ${code === null ? 'none' : String(code)})${tail ? `:\n${tail}` : '.'}`,
    );
  }

  private fail(message: string): void {
    if (this.state === 'error') return;
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const e of entries) e.cancel();
    if (entries.length) this.publishPending();
    // Its sub-agents died with it.
    const stopped: ChatItem[] = [];
    for (const it of this.adapter.items.values())
      if (it.kind === 'subagent' && it.status === 'running')
        stopped.push({ ...it, status: 'stopped', endedAt: this.d.now() });
    if (stopped.length) {
      const items = new Map(this.adapter.items);
      for (const it of stopped) items.set(it.id, it);
      this.adapter = { ...this.adapter, items };
      this.d.emit({ type: 'items', items: stopped });
    }
    this.turnActive = false;
    this.errorText = message;
    this.errorAt = this.d.now();
    this.state = 'error';
    this.lastTask = '';
    this.publishState();
  }
}

function legacyDecision(dec: ApprovalDecision): LegacyApprovalResponse {
  if (dec.behavior === 'deny')
    return { decision: { denied: { rejection: dec.message } } };
  return {
    decision: dec.always === true ? 'approved_for_session' : 'approved',
  };
}

function noteThread(note: CodexNotification): string | undefined {
  if (note.method === 'account/rateLimits/updated') return undefined;
  return note.params.threadId ?? undefined;
}

/** The Codex turn a notification belongs to, when it says. */
function noteTurn(note: CodexNotification): string | undefined {
  switch (note.method) {
    case 'item/started':
    case 'item/completed':
    case 'item/agentMessage/delta':
    case 'item/plan/delta':
    case 'turn/plan/updated':
    case 'item/commandExecution/outputDelta':
    case 'item/mcpToolCall/progress':
    case 'item/fileChange/patchUpdated':
    case 'item/fileChange/outputDelta':
      return note.params.turnId;
    case 'turn/started':
    case 'turn/completed':
      return note.params.turn.id;
    default:
      return undefined;
  }
}
