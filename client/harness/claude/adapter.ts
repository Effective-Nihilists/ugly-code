// Pure reducer: Claude Agent SDK messages -> UI ChatItems and ProxyEvents.
// No I/O and no runtime SDK imports (types only), so it runs in a task bundle
// and in tests. All SDK payloads are narrowed with zod safeParse; anything
// malformed or unknown is skipped, never thrown.
import type { SDKMessage, SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { resolveInCwd } from '../../../shared/harness/paths';
import { isInjectedUserText } from '../../../shared/harness/title';
import type { ChatItem, ProxyEvent, UsageInfo } from '../../../shared/harness/types';

export interface AdapterState {
  turn: number;
  items: Map<string, ChatItem>;
  streaming: string;
  /** Project directory, learned from system/init; used to resolve relative tool paths. */
  cwd?: string;
}

export function initialAdapterState(turn = 0): AdapterState {
  return { turn, items: new Map(), streaming: '' };
}

const RESULT_TEXT_CAP = 2000;
const SUMMARY_CAP = 240;

// ---------- schemas ----------

const looseRecord = z.record(z.string(), z.unknown());

const typeOnly = z.object({ type: z.string() });

const initMsg = z.object({
  type: z.literal('system'),
  subtype: z.literal('init'),
  model: z.string().catch(''),
  slash_commands: z.array(z.string()).catch([]),
  cwd: z.string().optional().catch(undefined),
});

const textBlock = z.object({ type: z.literal('text'), text: z.string() });
const toolUseBlock = z.object({ type: z.literal('tool_use'), id: z.string(), name: z.string(), input: looseRecord.catch({}) });
const toolResultBlock = z.object({
  type: z.literal('tool_result'),
  tool_use_id: z.string(),
  content: z.unknown().optional(),
  is_error: z.boolean().optional().catch(undefined),
});

const envelope = z.object({
  uuid: z.string().optional().catch(undefined),
  parent_tool_use_id: z.string().nullable().optional().catch(null),
  // Only present on stored SessionMessage records (depth-1 subagent content).
  parent_agent_id: z.string().nullable().optional().catch(null),
  isSynthetic: z.boolean().optional().catch(undefined),
  // Stored records the CLI injects or keeps for the transcript only: never a user bubble or a turn.
  isMeta: z.boolean().optional().catch(undefined),
  // getSessionMessages spells it in snake case.
  is_meta: z.boolean().optional().catch(undefined),
  isCompactSummary: z.boolean().optional().catch(undefined),
  isVisibleInTranscriptOnly: z.boolean().optional().catch(undefined),
  // Absent origin counts as human; any other kind (channel, peer, task-notification, ...) is injected.
  origin: z.object({ kind: z.string() }).optional().catch(undefined),
  message: z.unknown(),
});
const messageBody = z.object({ content: z.unknown() });

const streamEvent = z.object({
  parent_tool_use_id: z.string().nullable().optional().catch(null),
  event: z.object({
    type: z.literal('content_block_delta'),
    delta: z.object({ type: z.literal('text_delta'), text: z.string() }),
  }),
});

const resultMsg = z.object({ total_cost_usd: z.number().optional().catch(undefined) });

const rateLimit = z.object({
  rate_limit_info: z.object({
    rateLimitType: z.string().optional().catch(undefined),
    utilization: z.number().optional().catch(undefined),
    resetsAt: z.number().optional().catch(undefined),
  }),
});

// ---------- helpers ----------

function blocksOf(content: unknown): unknown[] {
  return Array.isArray(content) ? content : [];
}

function resultTextOf(content: unknown): string {
  if (typeof content === 'string') return content;
  const parts: string[] = [];
  for (const b of blocksOf(content)) {
    const t = textBlock.safeParse(b);
    if (t.success) parts.push(t.data.text);
  }
  return parts.join('\n');
}

const PATH_KEY: Record<string, string> = {
  Write: 'file_path',
  Edit: 'file_path',
  MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path',
};

/** Files a tool call writes to, absolute when cwd is known. Bash and read-only tools return []. */
export function pathsFromToolInput(name: string, input: Record<string, unknown>, cwd: string): string[] {
  const key = PATH_KEY[name];
  if (!key) return [];
  const v = input[key];
  return typeof v === 'string' && v ? [resolveInCwd(v, cwd)] : [];
}

function pct(u: number): number {
  const v = u <= 1 ? u * 100 : u;
  return Math.round(v * 100) / 100;
}

function summarize(text: string): string {
  const sentences = text.trim().split(/(?<=[.!?])\s+/).slice(0, 2);
  return sentences.join(' ').slice(0, SUMMARY_CAP);
}

interface Out {
  state: AdapterState;
  events: ProxyEvent[];
}

function withItems(s: AdapterState, changed: ChatItem[], extra: Partial<AdapterState> = {}): Out {
  const items = new Map(s.items);
  for (const it of changed) items.set(it.id, it);
  const events: ProxyEvent[] = changed.length ? [{ type: 'items', items: changed }] : [];
  return { state: { ...s, ...extra, items }, events };
}

// ---------- reducers per message type ----------

function onUser(s: AdapterState, raw: unknown): Out {
  const env = envelope.safeParse(raw);
  if (!env.success || env.data.parent_tool_use_id || env.data.parent_agent_id) return { state: s, events: [] };
  const body = messageBody.safeParse(env.data.message);
  if (!body.success) return { state: s, events: [] };
  const content = body.data.content;
  const d = env.data;
  const injected =
    d.isSynthetic === true ||
    d.isMeta === true ||
    d.is_meta === true ||
    d.isCompactSummary === true ||
    d.isVisibleInTranscriptOnly === true ||
    (d.origin !== undefined && d.origin.kind !== 'human');

  const changed: ChatItem[] = [];
  let text = '';
  if (typeof content === 'string') text = content;
  else {
    for (const b of blocksOf(content)) {
      const tr = toolResultBlock.safeParse(b);
      if (tr.success) {
        const prev = s.items.get(tr.data.tool_use_id);
        if (prev?.kind === 'tool') {
          changed.push({
            ...prev,
            status: tr.data.is_error ? 'error' : 'done',
            resultText: resultTextOf(tr.data.content).slice(0, RESULT_TEXT_CAP),
          });
        }
        continue;
      }
      const tb = textBlock.safeParse(b);
      if (tb.success) text += (text ? '\n' : '') + tb.data.text;
    }
  }

  // A compaction summary that lost its flags on the way (live stream) is still not a prompt.
  if (!injected && text.trim() && !isInjectedUserText(text) && env.data.uuid) {
    const turn = s.turn + 1;
    const r = withItems(s, [{ kind: 'user', id: env.data.uuid, turn, text }], { turn });
    return r;
  }
  return changed.length ? withItems(s, changed) : { state: s, events: [] };
}

function onAssistant(s: AdapterState, raw: unknown): Out {
  const env = envelope.safeParse(raw);
  if (!env.success || env.data.parent_tool_use_id || env.data.parent_agent_id) return { state: s, events: [] };
  const body = messageBody.safeParse(env.data.message);
  if (!body.success) return { state: s, events: [] };

  const changed: ChatItem[] = [];
  let textN = 0;
  for (const b of blocksOf(body.data.content)) {
    const tb = textBlock.safeParse(b);
    if (tb.success) {
      if (env.data.uuid && tb.data.text.trim()) {
        const id = textN === 0 ? env.data.uuid : `${env.data.uuid}:${textN}`;
        changed.push({ kind: 'assistant', id, turn: s.turn, text: tb.data.text });
      }
      textN++;
      continue;
    }
    const tu = toolUseBlock.safeParse(b);
    if (tu.success && !s.items.has(tu.data.id)) {
      changed.push({
        kind: 'tool',
        id: tu.data.id,
        turn: s.turn,
        name: tu.data.name,
        input: tu.data.input,
        status: 'running',
        paths: pathsFromToolInput(tu.data.name, tu.data.input, s.cwd ?? ''),
      });
    }
  }

  const r = withItems(s, changed, { streaming: '' });
  if (s.streaming !== '') r.events.push({ type: 'streaming', text: '' });
  return r;
}

function onStream(s: AdapterState, raw: unknown): Out {
  const p = streamEvent.safeParse(raw);
  if (!p.success || p.data.parent_tool_use_id) return { state: s, events: [] };
  const streaming = s.streaming + p.data.event.delta.text;
  return { state: { ...s, streaming }, events: [{ type: 'streaming', text: streaming }] };
}

function onResult(s: AdapterState, raw: unknown): Out {
  const p = resultMsg.safeParse(raw);
  const costUsd = p.success ? p.data.total_cost_usd : undefined;
  let lastText = '';
  const paths = new Set<string>();
  for (const it of s.items.values()) {
    if (it.turn !== s.turn) continue;
    if (it.kind === 'assistant') lastText = it.text;
    if (it.kind === 'tool') for (const x of it.paths) paths.add(x);
  }
  const end: ChatItem = {
    kind: 'turnEnd',
    id: `turnEnd-${s.turn}`,
    turn: s.turn,
    summary: summarize(lastText),
    ...(costUsd !== undefined ? { costUsd } : {}),
    paths: [...paths],
  };
  const r = withItems(s, [end], { streaming: '' });
  if (s.streaming !== '') r.events.push({ type: 'streaming', text: '' });
  return r;
}

function onRateLimit(s: AdapterState, raw: unknown): Out {
  const p = rateLimit.safeParse(raw);
  if (!p.success) return { state: s, events: [] };
  const { rateLimitType, utilization, resetsAt } = p.data.rate_limit_info;
  const usage: UsageInfo = {};
  if (rateLimitType === 'five_hour') {
    if (utilization !== undefined) usage.fiveHourPct = pct(utilization);
    if (resetsAt !== undefined) usage.fiveHourResetsAt = resetsAt;
  } else if (rateLimitType === 'seven_day') {
    if (utilization !== undefined) usage.weekPct = pct(utilization);
    if (resetsAt !== undefined) usage.weekResetsAt = resetsAt;
  }
  return Object.keys(usage).length ? { state: s, events: [{ type: 'usage', usage }] } : { state: s, events: [] };
}

function onSystem(s: AdapterState, raw: unknown): Out {
  const p = initMsg.safeParse(raw);
  if (!p.success) return { state: s, events: [] };
  return {
    state: p.data.cwd ? { ...s, cwd: p.data.cwd } : s,
    events: [{ type: 'meta', slashCommands: p.data.slash_commands, model: p.data.model }],
  };
}

function reduceUnknown(s: AdapterState, msg: unknown): Out {
  const t = typeOnly.safeParse(msg);
  if (!t.success) return { state: s, events: [] };
  switch (t.data.type) {
    case 'system':
      return onSystem(s, msg);
    case 'user':
      return onUser(s, msg);
    case 'assistant':
      return onAssistant(s, msg);
    case 'stream_event':
      return onStream(s, msg);
    case 'result':
      return onResult(s, msg);
    case 'rate_limit_event':
      return onRateLimit(s, msg);
    default:
      return { state: s, events: [] };
  }
}

/** Fold one SDK message into the adapter state. Never throws; unknown messages are ignored. */
export function reduceSdkMessage(s: AdapterState, msg: SDKMessage): Out {
  return reduceUnknown(s, msg);
}

/** Rebuild chat items from a stored transcript (getSessionMessages). Same reducer as the live path. */
export function itemsFromHistory(msgs: SessionMessage[], cwd?: string): { items: ChatItem[]; turn: number } {
  let s: AdapterState = { ...initialAdapterState(), ...(cwd ? { cwd } : {}) };
  for (const m of msgs) {
    if (m.type !== 'user' && m.type !== 'assistant') continue;
    s = reduceUnknown(s, m).state;
  }
  return { items: [...s.items.values()], turn: s.turn };
}
