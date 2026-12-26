import { planUsage } from '../claude/planUsage';
import { updatePreview } from './updatePreview';
import { messageDiagnostics } from './messageDiagnostics';
import { agentActivity } from '../proxy/agentActivity';
import { type QueueEdit } from '../../../shared/harness/queueEdit';
import { claudeContent } from './attachmentInputs';
import { claudeSettings } from './claudeSettings';
// Owns one Claude Agent SDK query() in streaming-input mode plus every pending
// tool approval and choice card. Pure-ish: all side effects (SDK, git snapshots, task
// publishing) are injected through ProxyDeps. Types only from the SDK.
import { formContent, safeAuthUrl } from '../../../shared/harness/elicitation';
import { PendingQueue } from './pendingQueue';
import type { QueueStore } from './queueStore';
import type {
  SettingRow,
  SettingsRequest,
} from '../../../shared/harness/agentSettings';
import type {
  Options,
  PermissionResult,
  Query,
  SDKMessage,
  SDKUserMessage,
  SessionMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type { ClaudePermission } from '../../../shared/harness/claudePermissions';
import { z } from 'zod';
import {
  ASSET_BUDGET_TOOL,
  isAutoAllowedAssetTool,
} from '../../../shared/harness/assets';
import type {
  AgentRow,
  ApprovalDecision,
  AssetSpendView,
  ChatItem,
  ChoiceOutcome,
  PendingApproval,
  PendingChoice,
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
import type { HarnessProxy } from './harnessProxy';
import {
  PresenceTracker,
  VIEWER_LOOKING_MS,
  type Presence,
  type ViewerReport,
} from './presence';
import {
  initialAdapterState,
  itemsFromHistory,
  turnEndsFromHistory,
  pruneSubAdapters,
  reduceSdkMessage,
  stopRunning,
  type AdapterState,
} from '../claude/adapter';
import {
  claudeEffort,
  flagSettings,
  modelPendingNote,
  startOptions,
  type ClaudeEffortLevel,
  type ModelOption,
  type SessionChoice,
} from '../../../shared/harness/sessionChoice';

function goalCommand(text: string): string | null | undefined {
  const arg = /^\/goal\s+([\s\S]+)$/.exec(text.trim())?.[1];
  return arg === 'clear' ? null : arg;
}

export interface QueryLike extends AsyncIterable<SDKMessage> {
  setPermissionMode?: Query['setPermissionMode'];
  interrupt(): Promise<unknown>;
  setModel(model?: string): Promise<void>;
  getContextUsage: Query['getContextUsage'];
  usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?(opts: {
    skipBehaviors: boolean;
  }): Promise<unknown>;
  /** Stops one background task (a sub-agent); optional so older fakes still type. */
  stopTask?: Query['stopTask'];
  /** Effort and ultracode mid-session; optional so older fakes still type. */
  applyFlagSettings?: Query['applyFlagSettings'];
  supportedAgents?: Query['supportedAgents'];
  supportedCommands?: Query['supportedCommands'];
  supportedModels?: Query['supportedModels'];
  mcpServerStatus?: Query['mcpServerStatus'];
  reloadPlugins?: Query['reloadPlugins'];
  reloadSkills?: Query['reloadSkills'];
  reconnectMcpServer?: Query['reconnectMcpServer'];
  setMcpPermissionModeOverride?: Query['setMcpPermissionModeOverride'];
  initializationResult?: Query['initializationResult'];
  updateSettings?: Query['updateSettings'];
  reloadOutputStyles?: Query['reloadOutputStyles'];
  toggleMcpServer?: Query['toggleMcpServer'];
  /** get_settings: sent by the SDK at runtime but not declared on Query. */
  getSettings?: () => Promise<unknown>;
}

/** The part of a get_settings reply that says whether ultracode took. */
const UltracodeSettingsSchema = z.object({
  ultracode: z.boolean().optional().catch(undefined),
  ultracodeAvailable: z.boolean().optional().catch(undefined),
});

const ULTRACODE_REFUSED =
  'Ultracode is not available for this model or account, so it stays off.';

export interface ProxyParams {
  sessionId: string;
  cwd: string;
  resume: boolean;
  claudePath: string;
  model?: string;
  /** Model, effort and ultracode to start with (the stored pick); unset: Claude Code's defaults. */
  choice?: SessionChoice;
}

export interface ProxyDeps {
  queueStore?: QueueStore;
  startQuery(
    prompt: AsyncIterable<SDKUserMessage>,
    options: Options,
  ): QueryLike;
  loadHistory(sessionId: string, cwd: string): Promise<SessionMessage[]>;
  /** Highest turn-<n> snapshot that already exists; new turns are numbered above it. */
  maxSnapshotTurn(): Promise<number>;
  /** Turns with a turn-<n>-end snapshot and the paths each changed; rebuilds turn rows on reopen. */
  historyTurnEnds?(): Promise<{ turn: number; paths: string[] }[]>;
  /** Snapshot before turn n. false: no snapshot (not a repo, too slow), so the turn cannot be undone. */
  snapshot(turn: number): Promise<boolean>;
  /** Snapshot at the end of turn n; the absolute paths the turn changed, or null when unknown. */
  snapshotEnd(turn: number): Promise<string[] | null>;
  restore(turn: number): Promise<UndoResult>;
  undoPreview(turn: number): Promise<UndoPreview>;
  listRecoveries(): Promise<RecoveryPoint[]>;
  restoreRecovery(ref: string): Promise<UndoResult>;
  emit(e: ProxyEvent): void;
  setTaskSnapshot(s: { state: ProxyState; pending: number }): void;
  now(): number;
  /** Keep the session's pick (and make it the default for new sessions). */
  saveChoice?(c: SessionChoice): Promise<void>;
  /** The stored pick to start with; read once, before the query starts. */
  loadChoice?(): Promise<SessionChoice>;
  claudeLimit?: {
    read(): Promise<number | null>;
    save(usd: number | null): Promise<void>;
  };
  /**
   * Extra query options: only MCP servers, allowed tools, the system prompt and hooks. Picked
   * key by key, so they can never replace canUseTool, resume, sessionId or cwd.
   */
  queryOptions?(): ExtraQueryOptions;
}

export type ExtraQueryOptions = Pick<
  Options,
  'mcpServers' | 'allowedTools' | 'systemPrompt' | 'hooks'
>;

/** Only the keys ExtraQueryOptions names, whatever else the object carries. */
function pickExtraOptions(o: ExtraQueryOptions | undefined): ExtraQueryOptions {
  if (!o) return {};
  return {
    ...(o.mcpServers !== undefined ? { mcpServers: o.mcpServers } : {}),
    ...(o.allowedTools !== undefined ? { allowedTools: o.allowedTools } : {}),
    ...(o.systemPrompt !== undefined ? { systemPrompt: o.systemPrompt } : {}),
    ...(o.hooks !== undefined ? { hooks: o.hooks } : {}),
  };
}

/** system/init and system/status carry the session's permission mode (status only when it changed). */
const ModeMessageSchema = z.object({
  type: z.literal('system'),
  subtype: z.enum(['init', 'status']),
  permissionMode: z.string().optional().catch(undefined),
});

/** Stop the proxy after this long with nothing running, nothing pending and no viewer pinging. */
export const IDLE_STOP_MS = 15 * 60_000;
/** While a sub-agent still runs, stop only after this long with nothing heard at all. */
export const SUBAGENT_IDLE_CEILING_MS = 2 * 60 * 60_000;
export { VIEWER_LOOKING_MS, type Presence, type ViewerReport };

/** After the session ends, stay up this long so attached viewers see why. */
export const ERROR_EXIT_MS = 3000;
/** How long an asset write waits, while idle, for a Claude-started turn to be consumed. */
export const TURN_START_GRACE_MS = 150;

/** A tool approval or a choice card: both are "needs you" and share the pending map. */
interface PendingEntry {
  approval: PendingApproval;
  /** Resolve with the user's answer; false when the answer does not fit (the card stays). */
  settle(dec: ApprovalDecision): boolean;
  /** Resolve as refused because nobody waits anymore (Stop, session end). */
  cancel(): void;
  /** Detach listeners; called once the entry leaves the map. */
  cleanup(): void;
}
type PermissionSuggestions = PermissionResultAllow['updatedPermissions'];
type PermissionResultAllow = Extract<PermissionResult, { behavior: 'allow' }>;

/** A push queue the proxy owns; stays open for the life of the proxy. */
class PromptQueue implements AsyncIterable<SDKUserMessage> {
  private buffer: SDKUserMessage[] = [];
  private waiters: ((r: IteratorResult<SDKUserMessage>) => void)[] = [];
  push(m: SDKUserMessage): void {
    const w = this.waiters.shift();
    if (w) w({ value: m, done: false });
    else this.buffer.push(m);
  }
  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const m = this.buffer.shift();
        if (m) return Promise.resolve({ value: m, done: false });
        return new Promise((res) => this.waiters.push(res));
      },
    };
  }
}

/** `c` with one field set, or left out when the value is undefined. */
function withField<K extends keyof SessionChoice>(
  c: SessionChoice,
  key: K,
  value: SessionChoice[K],
): SessionChoice {
  const out: SessionChoice = {};
  for (const k of ['model', 'effort', 'ultracode'] as const)
    if (k !== key && c[k] !== undefined) Object.assign(out, { [k]: c[k] });
  if (value !== undefined) Object.assign(out, { [key]: value });
  return out;
}

function newId(): string {
  return globalThis.crypto.randomUUID();
}

export class SessionProxy implements HarnessProxy {
  private adapter: AdapterState = initialAdapterState();
  private pending = new Map<string, PendingEntry>();
  private prompt = new PromptQueue();
  private query: QueryLike | undefined;
  /** A prompt (ours or injected) is in flight, or its turn end is still being recorded. */
  private turnActive = false;
  private stoppingTurn = false;
  /** A send is snapshotting before it reaches the query. */
  private dispatching = false;
  /** The message being snapshotted, not yet sent; shown first in the queue. */
  private dispatchingText: string | null = null;
  /** Stop was pressed while a message was being snapshotted: interrupt it once it starts. */
  private stopAfterDispatch = false;
  private queued = new PendingQueue();
  private suggestion = '';
  private setSuggestion(text: string): void {
    if (text === this.suggestion) return;
    this.suggestion = text;
    this.d.emit({ type: 'suggestion', text });
  }
  /** Turns sent without a snapshot; they cannot be undone. */
  private noSnapshot = new Set<number>();
  /** Start snapshots of turns Claude began by itself; the turn end waits for them. */
  private ownTurnSnapshots = new Map<number, Promise<void>>();
  /** turnSnapshotReady calls waiting for a Claude-started turn to be consumed; run by beginOwnTurn. */
  private turnStartWaiters: (() => void)[] = [];
  /** finishTurn of the turn that just ended, while it still records its end. */
  private ending: Promise<void> | null = null;
  private errorText: string | undefined;
  private errorAt: number | undefined;
  private objective: string | null = null;
  private updateGoal(objective: string | null): void {
    if (objective === this.objective) return;
    this.objective = objective;
    this.d.emit({ type: 'goal', objective });
  }

  private warning: string | undefined;
  private state: ProxyState = 'starting';
  private usage: UsageInfo = {};
  private streamingText = '';
  private slashCommands: string[] = [];
  private model: string;
  private activeLimit: number | null = null;
  private choice: SessionChoice;
  /** setChoice calls run one at a time. */
  private choiceChain: Promise<unknown> = Promise.resolve();
  /** The session's permission mode as Claude Code last reported it; unset until init. */
  private mode: string | undefined;
  private lastTask = '';
  private lastTouch: number;
  /** Start and end times in epoch milliseconds, recorded as each event occurs. */
  private turnStartedAt: number | undefined;
  private turnEndedAt: number | undefined;
  /** Who is looking, and since when questions have waited. */
  private viewers = new PresenceTracker();

  /** Why the picked model is not the running one; unset when it is (modelPendingNote). */
  private modelPending: string | undefined;
  /** The Claude Code version this session runs, from its init message. */
  private cliVersion: string | undefined;

  constructor(
    private readonly p: ProxyParams,
    private readonly d: ProxyDeps,
  ) {
    this.choice = p.choice ?? (p.model !== undefined ? { model: p.model } : {});
    this.model = this.choice.model ?? '';
    this.lastTouch = d.now();
  }

  async start(): Promise<void> {
    if (this.query) return;
    // The SDK spawns this path: a bare name would be resolved through PATH.
    if (!isAbsoluteCliPath(this.p.claudePath))
      throw new Error(
        `Claude Code must be started by its full path, not "${this.p.claudePath}"`,
      );
    let historyTurn = 0;
    this.queued = new PendingQueue(this.d.queueStore, this.p.sessionId);
    if (this.p.resume) this.queued.restore();
    if (this.p.resume) {
      try {
        const h = itemsFromHistory(
          await this.d.loadHistory(this.p.sessionId, this.p.cwd),
          this.p.cwd,
        );
        let items = h.items;
        try {
          const ends = (await this.d.historyTurnEnds?.()) ?? [];
          items = turnEndsFromHistory(items, ends);
        } catch (e) {
          console.warn('SessionProxy: rebuilding turn rows failed', e);
        }
        const next = initialAdapterState(h.turn);
        for (const it of items) next.items.set(it.id, it);
        next.cwd = this.p.cwd;
        // Commands and agents die with their process: one the transcript never saw finish is not running.
        this.adapter = stopRunning(next).state;
        for (const item of items) {
          if (item.kind !== 'user') continue;
          const objective = goalCommand(item.text);
          if (objective !== undefined) this.objective = objective;
        }
        historyTurn = h.turn;
      } catch (e) {
        console.warn('SessionProxy: loading history failed', e);
        this.warning = `Earlier messages could not be loaded (${e instanceof Error ? e.message : String(e)}). New messages still work.`;
      }
    }
    // Never reuse a turn number that already has a snapshot, so no ref is overwritten.
    const maxSnap = await this.d.maxSnapshotTurn().catch((e: unknown) => {
      console.warn('SessionProxy: listing snapshots failed', e);
      return 0;
    });
    this.adapter = {
      ...this.adapter,
      turn: Math.max(historyTurn, maxSnap),
      cwd: this.p.cwd,
    };
    if (this.d.loadChoice) {
      try {
        // An explicit model in the params still wins over the stored pick.
        this.choice = {
          ...(await this.d.loadChoice()),
          ...(this.p.model !== undefined ? { model: this.p.model } : {}),
        };
        if (this.choice.model !== undefined) this.model = this.choice.model;
      } catch (e) {
        console.warn('SessionProxy: reading the model pick failed', e);
      }
    }
    this.activeLimit = (await this.d.claudeLimit?.read()) ?? null;
    this.query = this.d.startQuery(this.prompt, {
      ...(this.activeLimit !== null ? { maxBudgetUsd: this.activeLimit } : {}),
      ...pickExtraOptions(this.d.queryOptions?.()),
      ...this.baseOptions(),
    });
    this.state = 'idle';
    this.publishState();
    void this.consume(this.query);
    void this.refreshPlan(this.query);
  }

  private baseOptions(): Options {
    const { sessionId, resume } = this.p;
    return {
      cwd: this.p.cwd,
      resume: resume ? sessionId : undefined,
      sessionId: resume ? undefined : sessionId,
      pathToClaudeCodeExecutable: this.p.claudePath,
      settingSources: ['user', 'project', 'local'],
      includePartialMessages: true,
      promptSuggestions: true,
      // Permit an explicit switch later. Leave the initial mode to Claude.
      allowDangerouslySkipPermissions: true,
      onElicitation: (r, { signal }) =>
        new Promise((resolve) => {
          if (signal.aborted || this.stoppingTurn) {
            resolve({ action: 'cancel' });
            return;
          }
          const url = r.mode === 'url' ? safeAuthUrl(r.url) : undefined;
          if (r.mode === 'url' && !url) {
            this.setWarning('Invalid MCP sign-in URL. Request declined.');
            resolve({ action: 'decline' });
            return;
          }
          const id = newId();
          const schema = url ? {} : (r.requestedSchema ?? {});
          const abort = () => {
            this.removePending(id);
            resolve({ action: 'cancel' });
          };
          const timer = setTimeout(() => {
            abort();
            this.setWarning('MCP request expired. Ask the agent to retry.');
          }, 10 * 60_000);
          this.pending.set(id, {
            approval: {
              id,
              toolName: 'mcp__' + r.serverName,
              input: { description: r.message },
              askedAt: this.d.now(),
              canAlwaysAllow: false,
              elicitation: { schema, url },
            },
            settle: (d) => {
              if (d.behavior === 'deny') {
                resolve({ action: 'decline' });
                return true;
              }
              const content = formContent(schema, d.answers);
              if (!content) return false;
              resolve(
                url ? { action: 'accept' } : { action: 'accept', content },
              );
              return true;
            },
            cancel: () => {
              resolve({ action: 'cancel' });
            },
            cleanup: () => {
              clearTimeout(timer);
              signal.removeEventListener('abort', abort);
            },
          });
          signal.addEventListener('abort', abort, { once: true });
          this.publishPending();
          this.publishState();
        }),
      canUseTool: (toolName, input, o) => this.canUseTool(toolName, input, o),
      // Claude Code keeps none of these across processes: every start re-applies the pick.
      ...startOptions(this.choice),
    };
  }

  updatePreview(): string | undefined {
    const first = this.pending.values().next().value;
    return updatePreview(
      this.state,
      this.adapter.items.values(),
      first?.approval,
    );
  }

  /**
   * State and open questions for a list that polls. Unlike attach, a read is not
   * activity: it never resets the idle clock, so a polled session still stops.
   */
  status(): {
    state: ProxyState;
    pending: number;
    agents: number;
    agentNames?: string[];
    agentRows?: AgentRow[];
  } {
    return {
      state: this.state,
      pending: this.pending.size,
      agents: 0,
      ...(this.state === 'error'
        ? {}
        : agentActivity(this.adapter.items, this.adapter.sub?.values())),
    };
  }

  attach(): ProxySnapshot {
    this.touch();
    const nested: SubagentItem[] = [];
    for (const sub of this.adapter.sub?.values() ?? [])
      for (const it of sub.items.values())
        if (it.kind === 'subagent') nested.push(it);
    return {
      sessionId: this.p.sessionId,
      cwd: this.p.cwd,
      harness: 'claude',
      ...(this.query?.setPermissionMode
        ? { claudePermission: this.mode ?? 'configured' }
        : {}),
      state: this.state,
      items: structuredClone([...this.adapter.items.values()]),
      pending: structuredClone(
        [...this.pending.values()].map((e) => e.approval),
      ),
      streamingText: this.streamingText,
      usage: { ...this.usage },
      slashCommands: [...this.slashCommands],
      model: this.model,
      turn: this.adapter.turn,
      ...this.queueView(),
      ...(this.suggestion ? { promptSuggestion: this.suggestion } : {}),
      ...(this.errorText !== undefined ? { error: this.errorText } : {}),
      ...(this.objective ? { goal: this.objective } : {}),
      ...(this.warning !== undefined ? { warning: this.warning } : {}),
      ...(nested.length ? { nestedAgents: structuredClone(nested) } : {}),
      choice: { ...this.choice },
      ...(this.modelPending !== undefined
        ? { modelPending: this.modelPending }
        : {}),
      ...(this.cliVersion !== undefined ? { cliVersion: this.cliVersion } : {}),
    };
  }

  private reportMode(mode: string): void {
    if (this.mode === mode) return;
    if (mode !== 'bypassPermissions') this.confirmedFullAccess = false;
    this.mode = mode;
    this.d.emit({
      type: 'meta',
      model: this.model,
      slashCommands: this.slashCommands,
      claudePermission: mode,
    });
  }

  // Only a confirmed choice in this live session grants host-side approval.
  private confirmedFullAccess = false;
  private changingMode = false;
  async changePermission(mode: ClaudePermission): Promise<void> {
    if (!this.query?.setPermissionMode)
      throw new Error('Claude permissions are unavailable in this session.');
    if (
      this.state !== 'idle' ||
      this.busy() ||
      this.queued.length ||
      this.changingMode
    )
      throw new Error('Wait for Claude to finish before changing permissions.');
    this.changingMode = true;
    try {
      const response = await this.query.setPermissionMode(mode);
      const actual = response?.mode ?? mode;
      this.reportMode(actual);
      this.confirmedFullAccess =
        mode === 'bypassPermissions' && actual === mode;
      if (actual !== mode)
        throw new Error('Claude kept a different permission mode.');
    } finally {
      this.changingMode = false;
    }
  }

  /** The permission mode Claude Code last reported ('plan', 'default', ...); unset before init. */
  permissionMode(): string | undefined {
    return this.mode;
  }

  lastTurnStartedAt(): number | undefined {
    return this.turnStartedAt;
  }

  lastTurnEndedAt(): number | undefined {
    return this.turnEndedAt;
  }

  /** A viewer is still attached; with `v`, also whether it is visible and focused. */
  ping(v?: ViewerReport): void {
    this.touch();
    if (v === undefined) return;
    this.viewers.report(v, this.d.now());
  }

  /** Who is looking, and since when questions have waited (for push notifications). */
  presence(now: number): Presence {
    return this.viewers.presence(now);
  }

  /**
   * Send a message. While a turn runs (or another send is being prepared) it is
   * queued and sent, with its own snapshot, right after that turn ends.
   */
  async send(text: string): Promise<{ queued: boolean }> {
    this.touch();
    if (this.changingMode)
      throw new Error('Wait for the permission change and send again.');
    if (!this.query) throw new Error('SessionProxy not started');
    if (this.state === 'error')
      throw new Error(
        `Session is in an error state: ${this.errorText ?? 'unknown'}`,
      );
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
      this.drain(); // messages queued behind a failed send still go
      throw e;
    }
    return { queued: false };
  }

  answer(approvalId: string, dec: ApprovalDecision): { ok: boolean } {
    this.touch();
    const e = this.pending.get(approvalId);
    if (!e?.settle(dec)) return { ok: false };
    this.removePending(approvalId);
    return { ok: true };
  }

  /**
   * Show a choice card (counted as "needs you" like an approval) and wait for it.
   * Aborting `signal` removes the card; Stop and the session ending cancel it.
   */
  askChoice(
    choice: PendingChoice,
    signal: AbortSignal,
  ): Promise<ChoiceOutcome> {
    if (this.ended() || this.stoppingTurn || signal.aborted)
      return Promise.resolve({ kind: 'cancelled' });
    const id = newId();
    return new Promise<ChoiceOutcome>((resolve) => {
      const onAbort = () => {
        if (this.pending.get(id) !== entry) return;
        this.removePending(id);
        resolve({ kind: 'cancelled' });
      };
      const entry: PendingEntry = {
        approval: {
          id,
          toolName: ASSET_BUDGET_TOOL,
          input: {},
          askedAt: this.d.now(),
          canAlwaysAllow: false,
          choice: structuredClone(choice),
        },
        settle: (dec) => {
          if (dec.behavior === 'deny') {
            resolve({ kind: 'declined' });
            return true;
          }
          const optionId = dec.answers?.choice;
          if (!choice.options.some((o) => o.id === optionId)) return false;
          resolve({ kind: 'chosen', optionId: optionId ?? '' });
          return true;
        },
        cancel: () => {
          resolve({ kind: 'cancelled' });
        },
        cleanup: () => {
          signal.removeEventListener('abort', onAbort);
        },
      };
      this.pending.set(id, entry);
      signal.addEventListener('abort', onAbort, { once: true });
      this.publishPending();
      this.publishState();
    });
  }

  /**
   * Resolves once the current turn's start snapshot is taken, so an asset tool writes
   * after it. The asset tools are allowed by rule (allowedTools), so the CLI never calls
   * canUseTool for them and its wait would not run. Never starts or marks a turn: the MCP
   * call does not say whether the main thread or a sub-agent made it, and a background
   * sub-agent's call while idle must not leave the session "running". It waits only for
   * an own-turn snapshot already in flight (begun by a send, a Claude-started message or
   * canUseTool), and returns at once when `signal` aborts (Stop).
   */
  turnSnapshotReady(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    const snap = this.ownTurnSnapshots.get(this.adapter.turn);
    if (snap !== undefined) return this.waitFor(snap, signal);
    // Nothing in flight. If the session is idle, the CLI may have started a turn whose
    // main assistant message this proxy has not consumed yet (the MCP call can outrun it),
    // so the snapshot has not been kicked off. Give that message a short grace to arrive;
    // an idle sub-agent call just waits it out. Never starts a turn itself.
    if (!this.ownTurnStarting()) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const cleanup = (): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        const i = this.turnStartWaiters.indexOf(onStart);
        if (i >= 0) this.turnStartWaiters.splice(i, 1);
      };
      const finish = (): void => {
        cleanup();
        resolve();
      };
      const onStart = (): void => {
        // The snapshot is now in flight: wait for it like any other call.
        const s = this.ownTurnSnapshots.get(this.adapter.turn);
        cleanup();
        if (s === undefined) resolve();
        else void this.waitFor(s, signal).then(resolve);
      };
      const timer = setTimeout(finish, TURN_START_GRACE_MS);
      this.turnStartWaiters.push(onStart);
      signal.addEventListener('abort', finish, { once: true });
    });
  }

  /** Resolves when `snap` settles or `signal` aborts. */
  private waitFor(snap: Promise<void>, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = (): void => {
        signal.removeEventListener('abort', done);
        resolve();
      };
      signal.addEventListener('abort', done, { once: true });
      void snap.then(done);
    });
  }

  /** Publish the session's paid asset spend; rides the usage event and the snapshot. */
  setAssetSpend(view: AssetSpendView): void {
    this.apply({ type: 'usage', usage: { assets: structuredClone(view) } });
  }

  /**
   * Stop the running turn. Queued messages are not sent; they are handed back
   * to the composer. A message already being snapshotted cannot be pulled back
   * (its snapshot is taken), so it is interrupted as soon as it starts.
   */
  async interrupt(): Promise<string[]> {
    this.touch();
    const back = this.queued.clear();
    if (back.length > 0) this.publishQueued();
    if (this.state === 'idle' && back.length) return back;
    // The SDK may never abort its permission signal after an interrupt.
    this.stoppingTurn = this.turnActive || this.dispatching;
    this.cancelPending();
    if (this.dispatching) {
      this.stopAfterDispatch = true;
      return back;
    }
    await this.query?.interrupt();
    return back;
  }

  /** Messages of one sub-agent seen live by this proxy ([] when none). */
  subagent(toolUseId: string): { items: ChatItem[] } {
    this.touch();
    const sub = this.adapter.sub?.get(toolUseId);
    return { items: sub ? structuredClone([...sub.items.values()]) : [] };
  }

  /** Stop one running sub-agent through the SDK; ok false when it is not running here. */
  async stopSubagent(toolUseId: string): Promise<{ ok: boolean }> {
    this.touch();
    const card = this.findCard(toolUseId);
    const id = card?.taskId ?? card?.agentId;
    if (card?.status !== 'running' || id === undefined || !this.query?.stopTask)
      return { ok: false };
    await this.query.stopTask(id);
    return { ok: true };
  }

  private findCard(
    id: string,
  ): Extract<ChatItem, { kind: 'subagent' }> | undefined {
    const main = this.adapter.items.get(id);
    if (main?.kind === 'subagent') return main;
    for (const sub of this.adapter.sub?.values() ?? []) {
      const it = sub.items.get(id);
      if (it?.kind === 'subagent') return it;
    }
    return undefined;
  }

  /** Model only (older pages); keeps effort and ultracode. */
  async setModel(model: string): Promise<void> {
    await this.setChoice({ ...this.choice, model });
  }

  /**
   * Move the live session to `next` and keep it. The model goes through setModel
   * (unset: Claude Code's default); effort and ultracode through flag settings,
   * always together. Ultracode the session refuses is turned off and said.
   */
  async setChoice(
    next: SessionChoice,
  ): Promise<{ choice: SessionChoice; refused?: string }> {
    // One at a time, each against the pick the one before it left.
    const run = this.choiceChain.then(() => this.applyChoice(next));
    this.choiceChain = run.catch(() => undefined);
    return run;
  }

  private async applyChoice(
    next: SessionChoice,
  ): Promise<{ choice: SessionChoice; refused?: string }> {
    this.touch();
    const prev = this.choice;
    // What the live session actually has; recorded even when a later step fails.
    let applied: SessionChoice = { ...prev };
    let refused: string | undefined;
    let failure: Error | undefined;
    const q = this.query;
    try {
      if (q && next.model !== prev.model) {
        await q.setModel(next.model);
        // The CLI took it: it runs the pick now, so nothing is pending.
        this.modelPending = undefined;
      }
      applied = withField(applied, 'model', next.model);
      const flagsChange =
        next.effort !== prev.effort ||
        (next.ultracode === true) !== (prev.ultracode === true);
      if (q?.applyFlagSettings && flagsChange) {
        try {
          await q.applyFlagSettings(flagSettings(next));
        } catch (e) {
          if (next.ultracode !== true) throw e;
          // Perhaps only ultracode was refused: the same effort without it.
          try {
            await q.applyFlagSettings({
              ...flagSettings(next),
              ultracode: false,
            });
          } catch {
            throw e;
          }
          next = { ...next, ultracode: false };
          refused = ULTRACODE_REFUSED;
        }
      }
      if (
        q === undefined ||
        q.applyFlagSettings !== undefined ||
        !flagsChange
      ) {
        applied = withField(applied, 'effort', next.effort);
        applied = withField(applied, 'ultracode', next.ultracode);
      }
      if (applied.ultracode === true && q?.getSettings) {
        const r = UltracodeSettingsSchema.safeParse(
          await q.getSettings().catch(() => undefined),
        );
        if (
          r.success &&
          (r.data.ultracode === false || r.data.ultracodeAvailable === false)
        ) {
          applied = { ...applied, ultracode: false };
          refused = ULTRACODE_REFUSED;
        }
      }
    } catch (e) {
      failure = e instanceof Error ? e : new Error(String(e));
    }
    this.choice = applied;
    if (applied.model !== prev.model)
      this.model = applied.model ?? (await this.defaultModelName());
    this.d.emit({
      type: 'meta',
      slashCommands: this.slashCommands,
      model: this.model,
      choice: { ...applied },
      modelPending: this.modelPending ?? null,
    });
    try {
      await this.d.saveChoice?.(applied);
    } catch (e) {
      console.error('SessionProxy: saving the model pick failed', e);
      this.setWarning(
        'The model pick applies to this session now but could not be saved, so it will not survive a restart.',
      );
    }
    if (failure !== undefined) throw failure;
    return { choice: applied, ...(refused !== undefined ? { refused } : {}) };
  }

  /** What Claude Code's default model resolves to, for the chip; '' when unknown. */
  private async defaultModelName(): Promise<string> {
    const list = await this.models().catch(() => []);
    const d = list.find((m) => m.value === 'default');
    return d?.resolvedModel ?? '';
  }

  async commands(agents: boolean) {
    if (agents)
      return ((await this.query?.supportedAgents?.()) ?? []).map((a) => ({
        name: a.name,
        detail: a.description,
      }));
    return ((await this.query?.supportedCommands?.()) ?? []).map((c) => ({
      name: c.name,
      detail: [c.argumentHint, c.description].filter(Boolean).join(' · '),
    }));
  }

  async agentSettings(request: SettingsRequest): Promise<SettingRow[]> {
    const limit = this.d.claudeLimit;
    if (request.action?.kind === 'claudeLimit') {
      if (!limit || request.section !== 'permissions')
        throw new Error('Claude spending limits unavailable.');
      await limit.save(request.action.usd);
    }
    const rows = await claudeSettings(
      this.query,
      this.p.cwd,
      this.permissionMode(),
      request,
    );
    if (request.section === 'permissions' && limit) {
      const nextLimitUsd = await limit.read();
      const format = (usd: number | null) =>
        usd === null ? 'No limit' : '$' + String(usd);
      rows.unshift({
        name: 'Claude spending limit',
        detail:
          'Current process · ' +
          format(this.activeLimit) +
          ' · Next launch · ' +
          format(nextLimitUsd),
        nextLimitUsd,
      });
    }
    return rows;
  }

  /** The models Claude Code offers here, with the effort levels each takes. */
  async models(): Promise<ModelOption[]> {
    const list = (await this.query?.supportedModels?.()) ?? [];
    return list.map((m) => ({
      value: m.value,
      displayName: m.displayName,
      ...(m.description ? { description: m.description } : {}),
      ...(m.resolvedModel !== undefined
        ? { resolvedModel: m.resolvedModel }
        : {}),
      effortLevels:
        m.supportsEffort === true
          ? (m.supportedEffortLevels ?? []).filter(
              (l): l is ClaudeEffortLevel => claudeEffort(l) !== undefined,
            )
          : [],
    }));
  }

  private assertIdle(what: string): void {
    if (
      this.busy() ||
      this.queued.length > 0 ||
      this.state === 'running' ||
      this.state === 'needs_you'
    ) {
      throw new Error(`Cannot ${what} while a turn is in progress`);
    }
  }

  async undoTurn(turn: number): Promise<UndoResult> {
    this.touch();
    this.assertIdle('undo');
    return this.d.restore(turn);
  }

  undoPreview(turn: number): Promise<UndoPreview> {
    return this.d.undoPreview(turn);
  }

  listRecoveries(): Promise<RecoveryPoint[]> {
    return this.d.listRecoveries();
  }

  async restoreRecovery(ref: string): Promise<UndoResult> {
    this.touch();
    this.assertIdle('restore files');
    return this.d.restoreRecovery(ref);
  }

  /** Called periodically by the task: true when the task should exit. */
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
    // A background sub-agent can run long after the turn ended; stopping would kill it.
    const limit = this.hasRunningSubagent()
      ? SUBAGENT_IDLE_CEILING_MS
      : IDLE_STOP_MS;
    return now - this.lastTouch >= limit;
  }

  private hasRunningSubagent(): boolean {
    return this.runningSubagents() > 0;
  }

  /** Sub-agents running now, the ones started by sub-agents too (none once the session failed). */
  private runningSubagents(): number {
    if (this.state === 'error') return 0;
    const running = (items: Map<string, ChatItem>): number =>
      [...items.values()].filter(
        (i) => i.kind === 'subagent' && i.status === 'running',
      ).length;
    let n = running(this.adapter.items);
    for (const sub of this.adapter.sub?.values() ?? []) n += running(sub.items);
    return n;
  }

  // ---------- internals ----------

  private canUseTool(
    toolName: string,
    input: Record<string, unknown>,
    o: {
      signal: AbortSignal;
      suggestions?: PermissionSuggestions;
      toolUseID?: string;
      agentID?: string;
      matchedAskRule?: unknown;
      defaultToNo?: boolean;
      autoModeUnchecked?: boolean;
      suppressAlwaysAllowRule?: boolean;
      decisionReason?: string;
      blockedPath?: string;
      mcpServer?: { name: string; source: string };
    },
  ): Promise<PermissionResult> {
    if (this.stoppingTurn)
      return Promise.resolve({ behavior: 'deny', message: 'Turn stopped' });
    const id = o.toolUseID ?? newId();
    // A main-thread request means a turn of ours is in flight (the CLI may have started
    // it). A sub-agent's request, e.g. a background one while idle, only asks.
    const main = o.agentID === undefined;
    if (main && this.ownTurnStarting()) this.beginOwnTurn();
    // The turn's files must be snapshotted before its first tool runs (bypass mode
    // never asks, so it cannot wait here).
    const snap = main
      ? this.ownTurnSnapshots.get(this.adapter.turn)
      : undefined;
    // ugly-code's own asset tools need no prompt; the budget card is their gate. They are
    // in allowedTools, so this is only a fallback: the tool itself awaits turnSnapshotReady.
    // The SDK can still delegate ordinary command and edit approvals to
    // the host in bypass mode. Keep explicit ask rules, safety prompts,
    // approval-gated tools, plan transitions and questions interactive.
    const approved =
      this.confirmedFullAccess &&
      this.mode === 'bypassPermissions' &&
      !this.changingMode &&
      !o.signal.aborted &&
      !o.matchedAskRule &&
      !o.defaultToNo &&
      !o.autoModeUnchecked &&
      !o.suppressAlwaysAllowRule &&
      !/rule|safety|policy|explicit/i.test(o.decisionReason ?? '') &&
      [
        'Bash',
        'Read',
        'Edit',
        'Write',
        'MultiEdit',
        'NotebookEdit',
        'Glob',
        'Grep',
      ].includes(toolName);
    const asked: Promise<PermissionResult> =
      approved || isAutoAllowedAssetTool(toolName)
        ? Promise.resolve({ behavior: 'allow', updatedInput: input })
        : this.ask(id, toolName, input, o);
    return snap === undefined
      ? asked
      : asked.then(async (r) => {
          if (r.behavior === 'allow') await snap;
          return r;
        });
  }

  private ask(
    id: string,
    toolName: string,
    input: Record<string, unknown>,
    o: {
      signal: AbortSignal;
      suggestions?: PermissionSuggestions;
      blockedPath?: string;
      decisionReason?: string;
      agentID?: string;
      mcpServer?: { name: string; source: string };
      suppressAlwaysAllowRule?: boolean;
    },
  ): Promise<PermissionResult> {
    return new Promise<PermissionResult>((resolve) => {
      const onAbort = () => {
        if (!this.pending.has(id)) return;
        this.removePending(id);
        resolve({ behavior: 'deny', message: 'Cancelled' });
      };
      const entry: PendingEntry = {
        approval: {
          id,
          toolName,
          input:
            toolName === 'AskUserQuestion' || toolName === 'ExitPlanMode'
              ? input
              : {
                  ...input,
                  workingDirectory: this.p.cwd,
                  ...(o.agentID ? { agent: o.agentID } : {}),
                  ...(o.mcpServer ? { server: o.mcpServer } : {}),
                  ...(o.blockedPath ? { blockedPath: o.blockedPath } : {}),
                  ...(o.decisionReason
                    ? { decisionReason: o.decisionReason }
                    : {}),
                },
          askedAt: this.d.now(),
          ...(o.suggestions?.length
            ? { permissionUpdates: o.suggestions }
            : {}),
          canAlwaysAllow:
            !o.suppressAlwaysAllowRule && (o.suggestions?.length ?? 0) > 0,
        },
        settle: (dec) => {
          if (dec.behavior === 'deny') {
            resolve({ behavior: 'deny', message: dec.message });
            return true;
          }
          // An approved plan leaves plan mode now; the CLI's next status names the new mode.
          if (toolName === 'ExitPlanMode' && this.mode === 'plan')
            this.reportMode('default');
          const answers =
            toolName === 'AskUserQuestion' && dec.answers
              ? { answers: dec.answers }
              : {};
          resolve({
            behavior: 'allow',
            updatedInput: { ...input, ...answers },
            ...(dec.always && !o.suppressAlwaysAllowRule && o.suggestions
              ? { updatedPermissions: o.suggestions }
              : {}),
          });
          return true;
        },
        cancel: () => {
          resolve({ behavior: 'deny', message: 'Session ended' });
        },
        cleanup: () => {
          o.signal.removeEventListener('abort', onAbort);
        },
      };
      this.pending.set(id, entry);
      if (o.signal.aborted) {
        onAbort();
        return;
      }
      o.signal.addEventListener('abort', onAbort, { once: true });
      this.publishPending();
      this.publishState();
    });
  }

  private ended(): boolean {
    return this.state === 'error';
  }

  private busy(): boolean {
    return this.turnActive || this.dispatching || this.pending.size > 0;
  }

  private touch(): void {
    this.lastTouch = this.d.now();
  }

  private queuedView(): string[] {
    return this.dispatchingText !== null
      ? [this.dispatchingText, ...this.queued.entries]
      : [...this.queued.entries];
  }

  editQueue(req: QueueEdit) {
    if (this.dispatching)
      throw new Error('A message is being sent. Try again.');
    this.queued.edit(req);
    this.publishQueued();
  }
  private queueRevision = newId();
  private queueView() {
    const queued = this.queuedView();
    const ready =
      queued.length > 0 &&
      !this.dispatching &&
      !this.stoppingTurn &&
      !this.ending &&
      !this.pending.size &&
      !this.ended() &&
      !this.drainingForUpgrade;
    return {
      queued,
      ...(ready
        ? {
            steerToken:
              this.queueRevision +
              '/' +
              String(this.adapter.turn) +
              (this.turnActive ? '/running' : '/idle'),
          }
        : {}),
    };
  }
  private publishQueued(): void {
    this.queueRevision = newId();
    this.d.emit({ type: 'queued', ...this.queueView() });
  }

  // Claude needs a separate snapshot for each prompt. Unlike Stop, this
  // interrupts only the current turn and keeps the FIFO on disk. Its result
  // event finishes the old snapshot before drain starts the next prompt.
  async steerQueued(index: number, token: string): Promise<void> {
    if (!this.query || index !== 0 || this.queueView().steerToken !== token)
      throw new Error('The queue or turn changed. Check it and try again.');
    this.touch();
    if (!this.turnActive) {
      this.drain();
      return;
    }
    const turn = this.adapter.turn;
    this.stoppingTurn = true;
    this.publishQueued();
    try {
      await this.query.interrupt();
    } catch (e) {
      if (this.adapter.turn === turn) {
        this.stoppingTurn = false;
        this.publishQueued();
      }
      throw e;
    }
  }

  /** Snapshot turn n+1, then hand the message to the query. */
  private async dispatch(text: string): Promise<void> {
    this.stoppingTurn = false;
    this.setSuggestion('');
    this.dispatching = true;
    this.ending = null; // the turn before is fully over once we send
    this.dispatchingText = text;
    this.publishState();
    try {
      const turn = this.adapter.turn + 1;
      const ok = await this.d.snapshot(turn);
      if (!ok) this.noSnapshot.add(turn);
      const msg: SDKUserMessage = {
        type: 'user',
        uuid: newId() as SDKUserMessage['uuid'],
        session_id: this.p.sessionId,
        message: {
          role: 'user',
          content: await claudeContent(text, this.p.sessionId),
        },
        parent_tool_use_id: null,
      };
      this.queued.commit();
      this.turnStartedAt = this.d.now();
      this.turnActive = true;
      this.dispatchingText = null;
      this.publishQueued();
      this.reduce(msg);
      this.prompt.push(msg);
      // A queued replacement is not the current goal until it reaches Claude.
      const objective = goalCommand(text);
      if (objective !== undefined) this.updateGoal(objective);
      if (this.stopAfterDispatch)
        void this.query?.interrupt().catch(() => undefined);
    } finally {
      this.dispatching = false;
      this.stopAfterDispatch = false;
      if (this.dispatchingText === null && this.queued.length)
        this.publishQueued();
      if (this.dispatchingText !== null) {
        this.dispatchingText = null;
        this.publishQueued();
      }
      this.publishState();
    }
  }

  /** Send the next queued message once nothing is running. */
  private drainingForUpgrade = false;
  async prepareUpgrade(): Promise<void> {
    this.drainingForUpgrade = true;
    // The retiring task no longer accepts answers. Leave interactive requests for resume.
    while (this.busy() && !this.pending.size && this.state !== 'error')
      await new Promise<void>((resolve) => setTimeout(resolve, 250));
  }

  private drain(): void {
    if (this.drainingForUpgrade) return;
    if (this.busy() || this.state === 'error') return;
    const next = this.queued.prepare();
    if (next === undefined) return;
    // Invalidate the interrupt action as soon as the next snapshot starts.
    const sending = this.dispatch(next);
    this.publishQueued();
    sending.catch((e: unknown) => {
      if (this.queued.rollback()) {
        this.publishQueued();
        this.setWarning(
          'Could not prepare the next message. It remains queued.',
        );
        return;
      }
      const why = e instanceof Error ? e.message : String(e);
      this.setWarning(`A queued message could not be sent (${why}): ${next}`);
      this.drain();
    });
  }

  /** A notice the session shows until the next one (also used by the asset tools). */
  setWarning(text: string): void {
    this.warning = text;
    this.d.emit({ type: 'warning', text });
  }

  /** Record the end of turn n, update its turn-end row, then let the next message go. */
  private async finishTurn(q: QueryLike, turn: number): Promise<void> {
    try {
      const own = this.ownTurnSnapshots.get(turn);
      if (own !== undefined) {
        this.ownTurnSnapshots.delete(turn);
        await own;
      }
      const paths = this.noSnapshot.has(turn)
        ? null
        : await this.d.snapshotEnd(turn);
      const id = `turnEnd-${turn}`;
      const prev = this.adapter.items.get(id);
      if (prev?.kind === 'turnEnd') {
        const next: ChatItem = {
          ...prev,
          ...(paths !== null ? { paths } : {}),
          ...(this.noSnapshot.has(turn) ? { undoable: false } : {}),
        };
        const items = new Map(this.adapter.items);
        items.set(id, next);
        this.adapter = { ...this.adapter, items };
        this.d.emit({ type: 'items', items: [next] });
      }
    } catch (e) {
      console.warn('SessionProxy: recording the turn end failed', e);
    } finally {
      // A turn the CLI started meanwhile keeps running.
      if (this.adapter.turn === turn) {
        this.turnActive = false;
        this.stoppingTurn = false;
      }
      this.turnEndedAt = this.d.now();
      this.touch();
      this.publishState();
      void this.refreshContext(q);
      void this.refreshPlan(q);
      this.drain();
    }
  }

  /** Drop one entry; messages queued behind it go once nothing else runs. */
  private removePending(id: string): void {
    this.pending.get(id)?.cleanup();
    this.pending.delete(id);
    this.publishPending();
    this.publishState();
    this.drain(); // a no-op while busy
  }

  close(): void {
    this.drainingForUpgrade = true;
    this.stoppingTurn = true;
    this.cancelPending();
  }

  private cancelPending(): void {
    if (!this.pending.size) return;
    const gone = [...this.pending];
    for (const [id, e] of gone) {
      this.pending.delete(id);
      e.cleanup();
      e.cancel();
    }
    this.publishPending();
    this.publishState();
    this.drain(); // a no-op while busy
  }

  private publishPending(): void {
    if (this.queued.length) this.publishQueued();
    this.d.emit({
      type: 'pending',
      pending: [...this.pending.values()].map((e) => e.approval),
    });
  }

  private computeState(): ProxyState {
    if (this.state === 'error') return 'error';
    if (this.pending.size > 0) return 'needs_you';
    return this.turnActive || this.dispatching ? 'running' : 'idle';
  }

  /** Recompute state, emit if it changed, and push the task snapshot on any state or pending change. */
  private publishState(): void {
    this.viewers.pending(this.pending.size, this.d.now());
    this.state = this.computeState();
    const key = `${this.state}:${this.pending.size}:${this.errorText ?? ''}`;
    if (key === this.lastTask) return;
    this.lastTask = key;
    this.d.emit({
      type: 'state',
      state: this.state,
      ...(this.errorText !== undefined ? { error: this.errorText } : {}),
    });
    this.d.setTaskSnapshot({ state: this.state, pending: this.pending.size });
  }

  private apply(e: ProxyEvent): void {
    if (e.type === 'warning') this.warning = e.text;
    if (e.type === 'reset') {
      this.streamingText = '';
      this.apply({
        type: 'usage',
        usage: { costUsd: 0, lastCostUsd: 0, categories: [], contextPct: 0 },
      });
      this.cancelPending();
      this.setSuggestion('');
    }
    if (e.type === 'streaming') this.streamingText = e.text;
    else if (e.type === 'usage') this.usage = { ...this.usage, ...e.usage };
    else if (e.type === 'meta') {
      this.slashCommands = e.slashCommands;
      if (e.model) this.model = e.model;
      if (e.cliVersion !== undefined) this.cliVersion = e.cliVersion;
    }
    this.d.emit(e);
    // The CLI said which model it runs: does the pick match it?
    if (e.type === 'meta' && e.model)
      this.checkModelPending().catch((err: unknown) => {
        console.warn('SessionProxy: checking the model pick failed', err);
      });
  }

  /** Compare the pick with the model the CLI reports; say so when it differs. */
  private async checkModelPending(): Promise<void> {
    const reported = this.model;
    const options = await this.models().catch(() => []);
    if (reported !== this.model) return; // a newer report or pick took over
    const note =
      modelPendingNote(this.choice, reported, this.cliVersion, options) ??
      undefined;
    if (note === this.modelPending) return;
    this.modelPending = note;
    if (note !== undefined)
      console.warn('[SessionProxy] model pick not applied', {
        picked: this.choice.model,
        running: reported,
        cliVersion: this.cliVersion,
      });
    this.d.emit({
      type: 'meta',
      slashCommands: this.slashCommands,
      model: this.model,
      modelPending: note ?? null,
    });
  }

  private readonly unmapped = messageDiagnostics('claude');
  private reduce(msg: SDKMessage): void {
    // An echo of a user message we already reduced must not bump the turn again.
    if (msg.type === 'user' && msg.uuid && this.adapter.items.has(msg.uuid))
      return;
    const r = reduceSdkMessage(this.adapter, msg, this.d.now());
    if (
      !r.events.length &&
      msg.type === 'system' &&
      ![
        'status',
        'hook_started',
        'hook_progress',
        'hook_response',
        'task_started',
        'task_notification',
        'task_progress',
        'task_updated',
        'background_tasks_changed',
      ].includes(msg.subtype)
    ) {
      this.unmapped(msg.subtype, this.cliVersion, this.adapter.turn, msg);
    }
    this.adapter = pruneSubAdapters(r.state);
    for (const e of r.events) this.apply(e);
  }

  private async consume(q: QueryLike): Promise<void> {
    try {
      for await (const msg of q) {
        // Anything heard (sub-agent messages and task events too) counts as activity.
        this.touch();
        // The SDK forwards active_goal but its public SDKMessage union omits it.
        if ((msg.type as string) === 'active_goal') {
          const event = z
            .object({
              value: z.object({ condition: z.string() }).nullable(),
            })
            .safeParse(msg);
          if (event.success)
            this.updateGoal(event.data.value?.condition ?? null);
          continue;
        }
        if (msg.type === 'prompt_suggestion') {
          // The SDK sends this after result, possibly while finishTurn is recording.
          if (
            !this.dispatching &&
            (!this.turnActive || this.ending) &&
            !this.queued.length
          )
            this.setSuggestion(msg.suggestion.trim());
          continue;
        }
        if (msg.type === 'system' && msg.subtype === 'commands_changed') {
          this.apply({
            type: 'meta',
            model: this.model,
            slashCommands: msg.commands.map((c) => c.name),
          });
          continue;
        }
        if (msg.type === 'result' && Number.isFinite(msg.total_cost_usd)) {
          const costUsd = msg.total_cost_usd;
          this.apply({
            type: 'usage',
            usage: {
              costUsd,
              ...(!this.p.resume || this.usage.costUsd !== undefined
                ? {
                    lastCostUsd: Math.max(
                      0,
                      costUsd - (this.usage.costUsd ?? 0),
                    ),
                  }
                : {}),
            },
          });
        }
        if (this.startsOwnTurn(msg)) this.beginOwnTurn();
        const m = ModeMessageSchema.safeParse(msg);
        if (m.success && m.data.permissionMode !== undefined)
          this.reportMode(m.data.permissionMode);
        this.reduce(msg);
        if (msg.type === 'result') {
          const ending = this.finishTurn(q, this.adapter.turn);
          this.ending = ending;
          void ending.finally(() => {
            if (this.ending === ending) this.ending = null;
          });
        }
      }
      this.fail('Session ended');
    } catch (e) {
      this.fail(e instanceof Error ? e.message : String(e));
    }
  }

  /**
   * Claude answering with nothing of ours in flight: the CLI started a turn by itself
   * (a background agent finished while idle). Only the main thread counts.
   */
  private startsOwnTurn(msg: SDKMessage): boolean {
    if (msg.type !== 'assistant' && msg.type !== 'stream_event') return false;
    return msg.parent_tool_use_id === null && this.ownTurnStarting();
  }

  /** Nothing of ours in flight: idle, or the last turn ended and only records its end. */
  private ownTurnStarting(): boolean {
    if (this.dispatching || this.state === 'error') return false;
    return !this.turnActive || this.ending !== null;
  }

  /** Number it n+1 and snapshot it like a sent message, so its turn end, Review and Undo work. */
  private beginOwnTurn(): void {
    this.stoppingTurn = false;
    this.setSuggestion('');
    const turn = this.adapter.turn + 1;
    this.adapter = { ...this.adapter, turn };
    this.turnStartedAt = this.d.now();
    this.turnActive = true;
    // If the last turn is still recording its end, snapshot after it (same git refs).
    const after = this.ending ?? Promise.resolve();
    this.ending = null;
    this.ownTurnSnapshots.set(
      turn,
      after
        .then(() => this.d.snapshot(turn))
        .then(
          (ok) => {
            if (!ok) this.noSnapshot.add(turn);
          },
          (e: unknown) => {
            console.warn(
              'SessionProxy: snapshot for a turn Claude started failed',
              e,
            );
            this.noSnapshot.add(turn);
          },
        ),
    );
    for (const w of this.turnStartWaiters.splice(0)) w();
    this.publishState();
  }

  /** The stream is over: deny every pending approval and park in the error state. */
  private fail(message: string): void {
    if (this.state === 'error') return;
    // Its sub-agents died with it.
    const stopped = stopRunning(this.adapter, this.d.now());
    this.adapter = stopped.state;
    for (const e of stopped.events) this.d.emit(e);
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const e of entries) {
      e.cleanup();
      e.cancel();
    }
    if (entries.length) this.publishPending();
    this.errorText = message;
    this.errorAt = this.d.now();
    this.state = 'error';
    this.lastTask = '';
    this.publishState();
  }

  private nextPlanRead = 0;
  private readingPlan = false;

  // Claude may only emit a limit event for the window closest to exhaustion.
  // Seed both windows on attach and refresh after turns, without scanning transcripts.
  private async refreshPlan(q: QueryLike): Promise<void> {
    const read =
      q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?.bind(q);
    if (
      !read ||
      this.readingPlan ||
      this.ended() ||
      this.d.now() < this.nextPlanRead
    )
      return;
    this.readingPlan = true;
    this.nextPlanRead = this.d.now() + 60_000;
    const before = this.usage;
    try {
      const raw = await read({ skipBehaviors: true });
      if (this.ended()) return;
      const usage = planUsage(raw, before, this.usage);
      if (Object.keys(usage).length) this.apply({ type: 'usage', usage });
    } catch (e) {
      if (!this.ended())
        console.warn('SessionProxy: reading Claude plan usage failed', e);
    } finally {
      this.readingPlan = false;
    }
  }

  private async refreshContext(q: QueryLike): Promise<void> {
    try {
      const r = await q.getContextUsage();
      const contextPct = Math.round(r.percentage);
      if (Number.isFinite(contextPct))
        this.apply({
          type: 'usage',
          usage: {
            contextPct,
            ...(Array.isArray(r.categories) && r.categories.length
              ? {
                  categories: r.categories.map(({ name, tokens }) => ({
                    name,
                    tokens,
                  })),
                }
              : {}),
          },
        });
    } catch (e) {
      console.warn('SessionProxy: getContextUsage failed', e);
    }
  }
}

export type { ChatItem };
