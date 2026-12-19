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
  | { kind: 'turnEnd'; id: string; turn: number; summary: string; costUsd?: number; paths: string[] };

export interface PendingApproval {
  id: string;
  toolName: string;
  input: Record<string, unknown>;
  askedAt: number;
  canAlwaysAllow: boolean;
}

export type ApprovalDecision = { behavior: 'allow'; always?: boolean } | { behavior: 'deny'; message: string };

export interface UsageInfo {
  contextPct?: number;
  fiveHourPct?: number;
  weekPct?: number;
  resetsAt?: number;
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
  error?: string;
}

export type ProxyEvent =
  | { type: 'items'; items: ChatItem[] } // upsert by id, in order
  | { type: 'streaming'; text: string } // replaces streamingText; '' clears
  | { type: 'pending'; pending: PendingApproval[] } // full replacement
  | { type: 'state'; state: ProxyState; error?: string }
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
}
