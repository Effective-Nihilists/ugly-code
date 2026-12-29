// Shared types for the harness UI: what a per-session proxy task publishes
// and what the page client renders. Imports nothing from any SDK.
import type { CodexPermission } from './codexPermissions';
import type { SessionFork } from './forks';
import type { SessionChoice } from './sessionChoice';

export type HarnessKind = 'claude' | 'codex';

export type SubagentStatus = 'running' | 'done' | 'failed' | 'stopped';

/** A sub-agent (Agent / Task tool call) as a card in its parent's chat. */
export type AgentRow = Pick<SubagentItem, 'id' | 'description' | 'status'>;

export interface SubagentItem {
  kind: 'subagent';
  clipped?: boolean;
  /** The parent's Agent tool_use id. */
  id: string;
  turn: number;
  description: string;
  /** The prompt it was given, capped. */
  prompt: string;
  subagentType?: string;
  model?: string;
  background: boolean;
  status: SubagentStatus;
  /** Transcript id: <session>/subagents/agent-<agentId>.jsonl. */
  agentId?: string;
  /** SDK task id, for stopTask. */
  taskId?: string;
  /** Epoch ms. */
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
  toolUses: number;
  /** Latest activity, one line. */
  activity?: string;
  /** Final report, capped. */
  report?: string;
}

export type ChatItem =
  | { kind: 'user'; clipped?: boolean; id: string; turn: number; text: string }
  | {
      kind: 'assistant';
      clipped?: boolean;
      id: string;
      turn: number;
      text: string;
      blocks?: import('./richOutput').OutputBlock[];
      generatedImage?: string | undefined;
    }
  | {
      kind: 'tool';
      id: string;
      turn: number;
      name: string;
      input: Record<string, unknown>;
      status: 'running' | 'done' | 'error';
      /** With 'error': it never finished, because its turn or its process ended. */
      stopped?: boolean;
      resultText?: string;
      clipped?: boolean;
      blocks?: import('./richOutput').OutputBlock[];
      links?: string[];
      paths: string[];
    }
  | {
      kind: 'turnEnd';
      id: string;
      turn: number;
      costUsd?: number;
      /** Files the turn changed: from the turn's snapshots when known, else from write/edit tools. */
      paths: string[];
      /** false: no snapshot was taken for this turn, so it cannot be undone. */
      undoable?: boolean;
    }
  | SubagentItem;

/** A question with labelled options that only the user can answer (e.g. the spending-limit card). */
export interface PendingChoice {
  title: string;
  body: string;
  options: { id: string; label: string }[];
}

/** How a choice card ended: an option was picked, it was declined, or nobody waits for it anymore. */
export type ChoiceOutcome =
  | { kind: 'chosen'; optionId: string }
  | { kind: 'declined' }
  | { kind: 'cancelled' };

export interface PendingApproval {
  id: string;
  toolName: string;
  input: Record<string, unknown>;
  askedAt: number;
  canAlwaysAllow: boolean;
  incomplete?: boolean;
  permissionUpdates?: unknown[];
  elicitation?: { schema: unknown; url?: string | undefined };
  /** Set on a choice card (toolName ASSET_BUDGET_TOOL, input {}); answered with answers.choice = option id. */
  choice?: PendingChoice;
}

export type PaidAssetKind = 'image' | 'model3d' | 'sound' | 'music';

/** The session's spending limit for paid assets. unset: not asked yet; off: "Don't generate". */
export type BudgetCap =
  | { kind: 'unset' }
  | { kind: 'usd'; usd: number }
  | { kind: 'unlimited' }
  | { kind: 'off' };

/** One paid call: what ugly.bot charged (estimated until the kind reports costUsd). */
export interface AssetSpendEntry {
  id: string;
  kind: PaidAssetKind;
  /** Repo-relative path of the written file, when one was written. */
  path?: string;
  costUsd: number;
  estimated: boolean;
  provider: string;
  /** Epoch ms. */
  at: number;
  ok: boolean;
  /** The provider's job (e.g. `meshy:<previewId>`): a later entry with the same key replaces this one. */
  key?: string;
}

/** A paid call still running. */
export interface AssetJob {
  id: string;
  kind: PaidAssetKind;
  label: string;
  /** 0..1 when known. */
  progress?: number;
  stage?: string;
  /** Epoch ms. */
  startedAt: number;
}

export interface AssetSpendView {
  cap: BudgetCap;
  spentUsd: number;
  /** Newest first, at most 50. */
  entries: AssetSpendEntry[];
  running: AssetJob[];
  /** Paths of every file the session generated (ok entries), not only the newest 50. */
  generated?: string[];
}

export type ApprovalDecision =
  | {
      behavior: 'allow';
      always?: boolean;
      /** AskUserQuestion: question text -> chosen label(s) (comma separated) or the user's own text. */
      answers?: Record<string, string>;
    }
  | { behavior: 'deny'; message: string };

export interface UsageInfo {
  host?: { cpuPct?: number; freeBytes?: number };
  categories?: { name: string; tokens: number }[];
  costUsd?: number;
  lastCostUsd?: number;
  contextPct?: number;
  contextTokens?: number;
  contextWindow?: number;
  fiveHourPct?: number;
  weekPct?: number;
  /** Epoch seconds when the 5-hour window resets. */
  fiveHourResetsAt?: number;
  /** Epoch seconds when the weekly window resets. */
  weekResetsAt?: number;
  /** Paid asset spend of this session; replaced whole on merge. */
  assets?: AssetSpendView;
}

export type ProxyState =
  'starting' | 'idle' | 'running' | 'needs_you' | 'error';

/** Position in one proxy task's durable chat event stream. */
export interface ChatCursor {
  run: string;
  seq: number;
}

export interface ProxySnapshot {
  earlier?: boolean;
  cursor?: ChatCursor;
  sessionId: string;
  cwd: string;
  harness: HarnessKind;
  state: ProxyState;
  items: ChatItem[];
  pending: PendingApproval[];
  streamingText: string;
  usage: UsageInfo;
  slashCommands: string[];
  model: string;
  turn: number;
  /** Messages sent while a turn was running; each is sent when the turn before it ends. */
  queued: string[];
  /** Identifies the turn and queue revision for Codex steering or Claude interrupt and send. */
  steerToken?: string;
  promptSuggestion?: string;
  error?: string;
  /** Something the user should know that did not stop the session (e.g. history failed to load). */
  goal?: string;
  warning?: string;
  /** Cards of sub-agents started by other sub-agents (not in `items`); kept live from subItems. */
  nestedAgents?: SubagentItem[];
  /** The session's model, effort and ultracode as picked (unset: Claude Code's defaults). */
  choice?: SessionChoice;
  /** Configured sandbox and approval policy before a full-access override. */
  codexPermissions?: { sandbox: string; approval: string };
  codexTurnMode?: CodexPermission;
  codexTurnFullAccess?: boolean;
  codexMode?: CodexPermission;
  codexFullAccess?: boolean;
  claudePermission?: string;
  /** Why the picked model is not the one running (see modelPendingNote); unset when it is. */
  modelPending?: string;
  /** The Claude Code version the session runs, as its init message says. */
  cliVersion?: string;
  /** Why this session cannot be forked (its turn numbers are unknown); unset when it can. */
  noFork?: string;
}

export type ProxyEvent = { cursor?: ChatCursor } & (
  | { type: 'reset' }
  | { type: 'items'; items: ChatItem[] } // upsert by id, in order
  | { type: 'streaming'; text: string } // replaces streamingText; '' clears
  | { type: 'pending'; pending: PendingApproval[] } // full replacement
  | {
      type: 'state';
      state: ProxyState;
      codexTurnMode?: CodexPermission;
      codexTurnFullAccess?: boolean;
      error?: string;
    }
  | { type: 'queued'; queued: string[]; steerToken?: string } // full replacement
  | { type: 'suggestion'; text: string }
  | { type: 'goal'; objective: string | null }
  | { type: 'warning'; text: string }
  | { type: 'usage'; usage: UsageInfo } // merged into current usage
  | {
      type: 'meta';
      slashCommands: string[];
      model: string;
      choice?: SessionChoice;
      codexMode?: CodexPermission;
      codexFullAccess?: boolean;
      claudePermission?: string;
      /** Set: the pick is not applied, and why. null: it is. Unset: unchanged. */
      modelPending?: string | null;
      cliVersion?: string;
      /** A new Codex session's thread id, once Codex has started the thread. */
      sessionId?: string;
    }
  /** Messages of one sub-agent (keyed by its Agent tool_use id); never part of the main chat. */
  | { type: 'subItems'; toolUseId: string; items: ChatItem[] }
);

export interface SessionRow {
  /** Former sidebar links for Codex guardian review threads owned by this session. */
  guardianIds?: string[];
  agents?: number;
  agentNames?: string[];
  sessionId: string;
  harness: HarnessKind;
  title: string;
  cwd: string;
  branch?: string;
  turnStartedAt?: number;
  turnDurationMs?: number;
  createdAt?: number;
  lastActive: number;
  diskBytes: number;
  /** From our own proxy task: needs_you / working / idle while it runs; not_running when none does. */
  status: 'needs_you' | 'working' | 'idle' | 'not_running';
  /** Set on a session that is a fork (see forks.ts). */
  fork?: SessionFork;
}

export interface UndoPreviewFile {
  path: string;
  action: 'restore' | 'delete';
  changedLater: boolean;
  /** For a delete: the turn is known to have created it (else "added since turn N"). */
  byTurn: boolean;
}

/** Why undo leaves a path alone. */
export type SkipReason =
  | 'nested-repo'
  | 'directory-in-the-way'
  | 'file-in-the-way'
  | 'symlink-in-path';

export interface SkippedPath {
  path: string;
  reason: SkipReason;
}

export interface UndoPreview {
  turn: number;
  files: UndoPreviewFile[];
  skipped: SkippedPath[];
}

export interface UndoResult {
  recoveryRef: string;
  restored: string[];
  deleted: string[];
  skipped: SkippedPath[];
}

export interface RecoveryPoint {
  ref: string;
  kind: 'undo' | 'restore';
  turn?: number;
  paths: string[];
  at: number;
  /** A fork's own files, saved when Keep removed its folder. */
  fork?: boolean;
}
