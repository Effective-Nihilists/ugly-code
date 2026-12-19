// Parsers for the text Claude Code writes about sub-agents: the Agent tool's result
// (an async-launch notice, or the hand-back report of a foreground run) and the
// <task-notification> record a background run leaves when it ends. Pure, never throws.
import type { SubagentStatus } from '../../../shared/harness/types';

export const REPORT_CAP = 4000;

export interface AgentToolResult {
  launched: boolean;
  agentId?: string;
  report?: string;
  toolUses?: number;
  durationMs?: number;
}

export interface TaskNotification {
  taskId?: string;
  toolUseId: string;
  status: SubagentStatus;
  result?: string;
  toolUses?: number;
  durationMs?: number;
}

const AGENT_ID = /(?:^|\n)agentId: ([A-Za-z0-9_-]+)/;
const USAGE_BLOCK = /<usage>([\s\S]*?)<\/usage>/;

function num(block: string, key: string): number | undefined {
  // Two spellings: `<tool_uses>26</tool_uses>` and `tool_uses: 26`.
  const m = new RegExp(`<${key}>(\\d+)</${key}>|(?:^|\\n)\\s*${key}:\\s*(\\d+)`).exec(block);
  const v = m?.[1] ?? m?.[2];
  return v === undefined ? undefined : Number(v);
}

function usageOf(text: string): { toolUses?: number; durationMs?: number } {
  const block = USAGE_BLOCK.exec(text)?.[1];
  if (block === undefined) return {};
  const toolUses = num(block, 'tool_uses');
  const durationMs = num(block, 'duration_ms');
  return { ...(toolUses !== undefined ? { toolUses } : {}), ...(durationMs !== undefined ? { durationMs } : {}) };
}

export function capReport(text: string): string {
  const t = text.trim();
  return t.length > REPORT_CAP ? `${t.slice(0, REPORT_CAP - 1).trimEnd()}…` : t;
}

export function parseAgentToolResult(text: string): AgentToolResult {
  const agentId = AGENT_ID.exec(text)?.[1];
  const base = agentId !== undefined ? { agentId } : {};
  if (text.trimStart().startsWith('Async agent launched')) return { launched: true, ...base };
  let body = text;
  // "[Subagent hand-back] ..." is one framing line before the report.
  if (body.trimStart().startsWith('[Subagent hand-back]')) body = body.trimStart().replace(/^[^\n]*\n?/, '');
  const cut = body.search(/(?:^|\n)agentId: |<usage>/);
  if (cut >= 0) body = body.slice(0, cut);
  const report = capReport(body);
  return { launched: false, ...base, ...(report !== '' ? { report } : {}), ...usageOf(text) };
}

function tag(text: string, name: string): string | undefined {
  return new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1];
}

export function notificationStatus(s: string): SubagentStatus | null {
  if (s === 'completed') return 'done';
  if (s === 'failed') return 'failed';
  if (s === 'stopped' || s === 'killed') return 'stopped';
  return null;
}

/** A `<task-notification>` record, or null when the text is not one. */
export function parseTaskNotification(text: string): TaskNotification | null {
  const t = text.trim();
  if (!t.startsWith('<task-notification>')) return null;
  const toolUseId = tag(t, 'tool-use-id')?.trim();
  const status = notificationStatus(tag(t, 'status')?.trim() ?? '');
  if (toolUseId === undefined || toolUseId === '' || status === null) return null;
  const taskId = tag(t, 'task-id')?.trim();
  const result = tag(t, 'result');
  return {
    ...(taskId ? { taskId } : {}),
    toolUseId,
    status,
    ...(result !== undefined && result.trim() !== '' ? { result: capReport(result) } : {}),
    ...usageOf(t),
  };
}

/** True when a user text is a task notification (never a message from the user). */
export function isTaskNotificationText(text: string): boolean {
  return text.trimStart().startsWith('<task-notification>');
}
