// Shared types for the harness UI: what a per-session proxy task publishes
// and what the page client renders. Imports nothing from any SDK.

export type HarnessKind = 'claude' | 'codex';

export type ChatItem =
  | { kind: 'user'; id: string; turn: number; text: string }
  | { kind: 'assistant'; id: string; turn: number; text: string }
  | {
      kind: 'tool';
      id: string;
      turn: number;
      name: string;
      input: Record<string, unknown>;
      status: 'running' | 'done' | 'error';
      resultText?: string;
      paths: string[];
    }
  | {
      kind: 'turnEnd';
      id: string;
      turn: number;
      summary: string;
      costUsd?: number;
      /** Files the turn changed: from the turn's snapshots when known, else from write/edit tools. */
      paths: string[];
      /** false: no snapshot was taken for this turn, so it cannot be undone. */
      undoable?: boolean;
    };

export interface PendingApproval {
  id: string;
  toolName: string;
  input: Record<string, unknown>;
  askedAt: number;
  canAlwaysAllow: boolean;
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
  contextPct?: number;
  fiveHourPct?: number;
  weekPct?: number;
  /** Epoch seconds when the 5-hour window resets. */
  fiveHourResetsAt?: number;
  /** Epoch seconds when the weekly window resets. */
  weekResetsAt?: number;
}

export type ProxyState = 'starting' | 'idle' | 'running' | 'needs_you' | 'error';

export interface ProxySnapshot {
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
  error?: string;
  /** Something the user should know that did not stop the session (e.g. history failed to load). */
  warning?: string;
  /** The session was opened somewhere else (a terminal); this proxy stopped writing. */
  elsewhere?: boolean;
}

export type ProxyEvent =
  | { type: 'items'; items: ChatItem[] } // upsert by id, in order
  | { type: 'streaming'; text: string } // replaces streamingText; '' clears
  | { type: 'pending'; pending: PendingApproval[] } // full replacement
  | { type: 'state'; state: ProxyState; error?: string; elsewhere?: boolean }
  | { type: 'queued'; queued: string[] } // full replacement
  | { type: 'warning'; text: string }
  | { type: 'usage'; usage: UsageInfo } // merged into current usage
  | { type: 'meta'; slashCommands: string[]; model: string };

export interface SessionRow {
  sessionId: string;
  harness: HarnessKind;
  title: string;
  cwd: string;
  branch?: string;
  lastActive: number;
  diskBytes: number;
  status: 'needs_you' | 'working' | 'watch_only' | 'idle';
  /** watch_only only because a claude process runs in the same folder (its session is unknown): may be taken over after a confirm. */
  maybeTerminal?: boolean;
}

export interface UndoPreviewFile {
  path: string;
  action: 'restore' | 'delete';
  changedLater: boolean;
  /** For a delete: the turn is known to have created it (else "added since turn N"). */
  byTurn: boolean;
}

/** Why undo leaves a path alone. */
export type SkipReason = 'nested-repo' | 'directory-in-the-way' | 'file-in-the-way' | 'symlink-in-path';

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
}
