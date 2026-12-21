// Chat items of a Codex sub-agent from its rollout file (spec ruling 11: live from
// the proxy, else from the rollout). Pure: one rollout record in, the state out.
//
// Rollout records (codex-cli 0.179) carry `response_item` payloads: user and
// assistant `message`s, `function_call` / `custom_tool_call` and their `*_output`,
// plus reasoning, developer messages and agent-to-agent messages that are not shown.
// A sub-agent spawned as a fork starts with a copy of its parent's history; the
// "You are now a newly spawned" developer message marks where its own work starts.
import { z } from 'zod';
import type { ChatItem } from '../../../shared/harness/types';
import type { AdapterState } from '../claude/adapter';
import type { TranscriptFormat } from './subagentHistory';

/** AdapterState plus whether the sub-agent's turn is still open. */
export interface CodexRolloutState extends AdapterState {
  running?: boolean;
}

const RESULT_CAP = 2000;
const SPAWN_MARK = 'You are now a newly spawned';

// Context Codex injects as user messages.
const INJECTED = [
  '# AGENTS.md',
  '<environment_context>',
  '<user_instructions>',
  '<INSTRUCTIONS>',
];

const TextPart = z.object({
  type: z.string(),
  text: z.string().optional().catch(undefined),
});

const RecordSchema = z.object({
  type: z.string(),
  payload: z.unknown(),
});

const MessageSchema = z.object({
  type: z.literal('message'),
  id: z.string().optional().catch(undefined),
  role: z.string(),
  content: z.array(TextPart).catch([]),
});

export const CallSchema = z.object({
  type: z.enum(['function_call', 'custom_tool_call']),
  call_id: z.string(),
  name: z.string().catch('tool'),
  arguments: z.string().optional().catch(undefined),
  input: z.string().optional().catch(undefined),
});

export const OutputSchema = z.object({
  type: z.enum(['function_call_output', 'custom_tool_call_output']),
  call_id: z.string(),
  output: z.union([z.string(), z.array(TextPart)]).catch(''),
});

const EventSchema = z.object({ type: z.string() });

const ArgsSchema = z.record(z.string(), z.unknown());

function textOf(parts: z.infer<typeof TextPart>[]): string {
  return parts
    .flatMap((p) =>
      (p.type === 'input_text' || p.type === 'output_text') &&
      p.text !== undefined
        ? [p.text]
        : [],
    )
    .join('\n')
    .trim();
}

function cap(text: string, n: number): string {
  return text.length > n ? `${text.slice(0, n)}…` : text;
}

function parseArgs(raw: string | undefined): Record<string, unknown> {
  if (raw === undefined || raw === '') return {};
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return { input: raw }; // not JSON: shown as the raw input
  }
  const r = ArgsSchema.safeParse(v);
  return r.success ? r.data : { input: raw };
}

/** The `cmd` of an `exec` script calling tools.exec_command({cmd: "..."}), else null. */
function execCommand(script: string): string | null {
  const m = /\bcmd\s*:\s*("(?:[^"\\]|\\.)*")/.exec(script);
  if (!m) return null;
  try {
    const v: unknown = JSON.parse(m[1]);
    return typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}

/** Files an apply_patch names (Add / Update / Delete File lines). */
function patchPaths(patch: string): string[] {
  const out: string[] = [];
  for (const m of patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm))
    out.push(m[1].trim());
  return out;
}

/** A tool call as the chat shows it: shell commands as Bash, patches as Edit. */
export function codexToolItem(
  c: z.infer<typeof CallSchema>,
  turn: number,
): Extract<ChatItem, { kind: 'tool' }> {
  const base = {
    kind: 'tool' as const,
    id: c.call_id,
    turn,
    status: 'running' as const,
  };
  const raw = c.type === 'custom_tool_call' ? c.input : c.arguments;
  if (c.name === 'apply_patch') {
    const arg = parseArgs(c.arguments).input;
    const patch = c.input ?? (typeof arg === 'string' ? arg : '');
    const paths = patchPaths(patch);
    return {
      ...base,
      name: 'Edit',
      input: { file_path: paths[0] ?? '' },
      paths,
    };
  }
  if (c.type === 'custom_tool_call' && c.name === 'exec') {
    const cmd = execCommand(raw ?? '');
    return {
      ...base,
      name: 'Bash',
      input: { command: cmd ?? raw ?? '' },
      paths: [],
    };
  }
  const args = parseArgs(raw);
  if (c.name === 'exec_command' || c.name === 'shell') {
    const cmd = args.cmd ?? args.command;
    const command = Array.isArray(cmd)
      ? cmd.map(String).join(' ')
      : typeof cmd === 'string'
        ? cmd
        : (raw ?? '');
    return { ...base, name: 'Bash', input: { command }, paths: [] };
  }
  return { ...base, name: c.name, input: args, paths: [] };
}

/** Fold one rollout line (already JSON-parsed) into the state. */
export function foldCodexRolloutRecord(
  s: AdapterState,
  rec: unknown,
): CodexRolloutState {
  const r = RecordSchema.safeParse(rec);
  if (!r.success) return s;
  if (r.data.type === 'event_msg') {
    const e = EventSchema.safeParse(r.data.payload);
    if (!e.success) return s;
    if (e.data.type === 'task_started') return { ...s, running: true };
    if (e.data.type === 'task_complete' || e.data.type === 'turn_aborted')
      return { ...s, running: false };
    return s;
  }
  if (r.data.type !== 'response_item') return s;
  const p = r.data.payload;

  const msg = MessageSchema.safeParse(p);
  if (msg.success) {
    const text = textOf(msg.data.content);
    if (msg.data.role === 'developer') {
      // A forked sub-agent: what came before was its parent's.
      return text.startsWith(SPAWN_MARK)
        ? { ...s, items: new Map(), dropped: 0 }
        : s;
    }
    if (text === '') return s;
    if (msg.data.role === 'user') {
      if (INJECTED.some((t) => text.startsWith(t))) return s;
      const turn = s.turn + 1;
      const id = msg.data.id ?? `user-${String(s.items.size)}`;
      const items = new Map(s.items);
      items.set(id, { kind: 'user', id, turn, text });
      return { ...s, turn, items };
    }
    if (msg.data.role === 'assistant') {
      const id = msg.data.id ?? `assistant-${String(s.items.size)}`;
      const items = new Map(s.items);
      items.set(id, { kind: 'assistant', id, turn: s.turn, text });
      return { ...s, items };
    }
    return s;
  }

  const call = CallSchema.safeParse(p);
  if (call.success) {
    // Agent-to-agent plumbing (send_message, spawn_agent, ...) is not the sub-agent's work.
    if (
      call.data.name === 'send_message' ||
      call.data.name === 'spawn_agent' ||
      call.data.name === 'list_agents' ||
      call.data.name === 'wait'
    )
      return s;
    const items = new Map(s.items);
    items.set(call.data.call_id, codexToolItem(call.data, s.turn));
    return { ...s, items };
  }

  const out = OutputSchema.safeParse(p);
  if (out.success) {
    const it = s.items.get(out.data.call_id);
    if (it?.kind !== 'tool') return s;
    const text =
      typeof out.data.output === 'string'
        ? out.data.output
        : textOf(out.data.output);
    const items = new Map(s.items);
    items.set(it.id, {
      ...it,
      status: 'done',
      ...(text !== '' ? { resultText: cap(text, RESULT_CAP) } : {}),
    });
    return { ...s, items };
  }
  return s;
}

/** Cheap pre-filter on a line's first bytes: only these records are parsed. */
export function codexLineWanted(head: string): boolean {
  return (
    head.includes('"type":"response_item"') ||
    head.includes('"type":"event_msg"')
  );
}

/** The sub-agent's turn is open: started and not yet completed or aborted. */
export function codexRolloutRunning(s: AdapterState): boolean {
  return 'running' in s && s.running === true;
}

/** The rollout as readSubagentItems reads it. */
export const CODEX_ROLLOUT: TranscriptFormat = {
  wanted: codexLineWanted,
  fold: foldCodexRolloutRecord,
};
