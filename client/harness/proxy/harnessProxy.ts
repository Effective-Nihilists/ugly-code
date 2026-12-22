import { type QueueEdit } from '../../../shared/harness/queueEdit';
import type {
  SettingsRequest,
  SettingRow,
} from '../../../shared/harness/agentSettings';
// What the proxy task needs from a session proxy, whichever CLI runs the session:
// SessionProxy (Claude Code) and the Codex proxy both implement it, so the task and
// everything above the wire stay harness-neutral. Claude-only hooks (asset tools,
// permission mode) live on SessionProxy itself.
import type {
  AgentRow,
  ApprovalDecision,
  ChatItem,
  ProxySnapshot,
  ProxyState,
  RecoveryPoint,
  UndoPreview,
  UndoResult,
} from '../../../shared/harness/types';
import type {
  ModelOption,
  SessionChoice,
} from '../../../shared/harness/sessionChoice';
import type { Presence, ViewerReport } from './presence';

export interface HarnessProxy {
  start(): Promise<void>;
  /** `agents`: sub-agents running now (a background one can outlive the turn). */
  status(): {
    state: ProxyState;
    pending: number;
    agentNames?: string[];
    agentRows?: AgentRow[];
    agents?: number;
  };
  updatePreview(): string | undefined;
  attach(): ProxySnapshot;
  history?(
    before: string,
    exact: boolean,
  ): Promise<{ items: ChatItem[]; more: boolean }>;
  lastTurnStartedAt(): number | undefined;
  lastTurnEndedAt(): number | undefined;
  ping(v?: ViewerReport): void;
  presence(now: number): Presence;
  editQueue(req: QueueEdit): void;
  send(text: string): Promise<{ queued: boolean }>;
  answer(approvalId: string, dec: ApprovalDecision): { ok: boolean };
  /** Stops the running turn; returns the queued messages handed back to the composer. */
  interrupt(): Promise<string[]>;
  subagent(toolUseId: string): { items: ChatItem[] };
  stopSubagent(toolUseId: string): Promise<{ ok: boolean }>;
  /** Model only (older pages); keeps effort and the rest of the pick. */
  setModel(model: string): Promise<void>;
  setChoice(
    next: SessionChoice,
  ): Promise<{ choice: SessionChoice; refused?: string }>;
  agentSettings(request: SettingsRequest): Promise<SettingRow[]>;
  models(): Promise<ModelOption[]>;
  undoTurn(turn: number): Promise<UndoResult>;
  undoPreview(turn: number): Promise<UndoPreview>;
  listRecoveries(): Promise<RecoveryPoint[]>;
  restoreRecovery(ref: string): Promise<UndoResult>;
  shouldExit(now: number): boolean;
  /** A new session that branches off this one after `turn`; absent where the harness cannot. */
  fork?(turn: number): Promise<{ sessionId: string }>;
}
