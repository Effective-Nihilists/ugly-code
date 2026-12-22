import { UserPart, userPartText } from '../../../shared/harness/chatFiles';
// Pure reducer: Claude Agent SDK messages -> UI ChatItems and ProxyEvents.
// No I/O and no runtime SDK imports (types only), so it runs in a task bundle
// and in tests. All SDK payloads are narrowed with zod safeParse; anything
// malformed or unknown is skipped, never thrown.
import { maskDetails } from '../../../shared/harness/elicitation';
import type {
  SDKMessage,
  SessionMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  ASSET_TOOL_PREFIX,
  assetToolName,
} from '../../../shared/harness/assets';
import { resolveInCwd } from '../../../shared/harness/paths';
import {
  isInjectedUserText,
  localCommandText,
} from '../../../shared/harness/title';
import type {
  ChatItem,
  ProxyEvent,
  SubagentItem,
  SubagentStatus,
  UsageInfo,
} from '../../../shared/harness/types';
import { trimItem } from './trimItems';
import {
  capReport,
  isTaskNotificationText,
  notificationStatus,
  parseAgentToolResult,
  parseResumedAgentId,
  parseTaskNotification,
} from './subagentText';

export interface AdapterState {
  turn: number;
  items: Map<string, ChatItem>;
  streaming: string;
  /** Project directory, learned from system/init; used to resolve relative tool paths. */
  cwd?: string;
  /** One adapter per sub-agent, keyed by its Agent tool_use id (flat, nested ones too). Top level only. */
  sub?: Map<string, AdapterState>;
  /** SDK task id -> Agent tool_use id. Top level only. */
  tasks?: Map<string, string>;
  /** SendMessage tool_use id -> the card of the agent it messaged (a resumed run reports under it). */
  messaged?: Map<string, string>;
  /** Clock for live messages (epoch ms); stored records carry their own timestamp. */
  now?: number;
  /** The API message the last tool call came in: a newer one means its tools are over. */
  messageId?: string;
  /** Sub-agent adapters only: oldest items dropped to stay under SUB_ITEMS_MAX. */
  dropped?: number;
}

/** Items kept per sub-agent; older ones are only in its transcript. */
export const SUB_ITEMS_MAX = 300;
/** Finished sub-agents whose items stay in memory (the view falls back to the transcript). */
export const FINISHED_SUBS_KEPT = 8;

export function initialAdapterState(turn = 0): AdapterState {
  return { turn, items: new Map(), streaming: '' };
}

import { toolOutput } from '../toolOutput';
import { cleanInput } from '../../../shared/harness/richOutput';
const PROMPT_CAP = 4000;
const ACTIVITY_CAP = 160;
const AGENT_TOOLS = new Set(['Agent', 'Task']);
const SEND_MESSAGE = 'SendMessage';
/** Results of a call that was cut off: Claude Code's own notes, or a command killed by a signal. */
const INTERRUPTED =
  /^(?:\[?(?:request|tool call) interrupted\b|exit code (?:130|137|143|144)\b)/i;

// ---------- schemas ----------

const looseRecord = z.record(z.string(), z.unknown());

const typeOnly = z.object({ type: z.string() });

const initMsg = z.object({
  type: z.literal('system'),
  subtype: z.literal('init'),
  model: z.string().catch(''),
  slash_commands: z.array(z.string()).catch([]),
  cwd: z.string().optional().catch(undefined),
  claude_code_version: z.string().optional().catch(undefined),
});

const textBlock = z.object({
  type: z.literal('text'),
  text: z.string(),
  citations: z.array(z.unknown()).nullish(),
});
const toolUseBlock = z.object({
  type: z.literal('tool_use'),
  id: z.string(),
  name: z.string(),
  input: looseRecord.catch({}),
});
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
  timestamp: z.string().optional().catch(undefined),
  message: z.unknown(),
});

const agentInput = z.object({
  description: z.string().catch(''),
  prompt: z.string().catch(''),
  subagent_type: z.string().optional().catch(undefined),
  model: z.string().optional().catch(undefined),
  run_in_background: z
    .union([z.boolean(), z.string()])
    .optional()
    .catch(undefined),
});

const parentOf = z.object({ parent_tool_use_id: z.string().min(1) });

const taskStarted = z.object({
  subtype: z.literal('task_started'),
  task_id: z.string(),
  tool_use_id: z.string().optional().catch(undefined),
  subagent_type: z.string().optional().catch(undefined),
  is_backgrounded: z.boolean().optional().catch(undefined),
});
const taskProgress = z.object({
  subtype: z.literal('task_progress'),
  task_id: z.string(),
  tool_use_id: z.string().optional().catch(undefined),
  usage: z.object({ tool_uses: z.number() }).optional().catch(undefined),
  last_tool_name: z.string().optional().catch(undefined),
  summary: z.string().optional().catch(undefined),
});
const taskUpdated = z.object({
  subtype: z.literal('task_updated'),
  task_id: z.string(),
  patch: z.object({ status: z.string().optional().catch(undefined) }),
});
const taskNotification = z.object({
  subtype: z.literal('task_notification'),
  task_id: z.string(),
  tool_use_id: z.string().optional().catch(undefined),
  status: z.string(),
  usage: z
    .object({ tool_uses: z.number(), duration_ms: z.number() })
    .optional()
    .catch(undefined),
});
const messageBody = z.object({
  content: z.unknown(),
  id: z.string().optional().catch(undefined),
});

const streamEvent = z.object({
  parent_tool_use_id: z.string().nullable().optional().catch(null),
  event: z.object({
    type: z.literal('content_block_delta'),
    delta: z.object({ type: z.literal('text_delta'), text: z.string() }),
  }),
});

const resultMsg = z.object({
  subtype: z.string().optional(),
  is_error: z.boolean().optional(),
  errors: z.array(z.string()).catch([]),
  stop_reason: z.string().nullish(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
  permission_denials: z.array(z.object({ tool_name: z.string() })).catch([]),
  total_cost_usd: z.number().optional().catch(undefined),
});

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
  // ugly-code's asset tools: generated files join the rail and the turn's paths.
  [assetToolName('generate_image')]: 'path',
  [assetToolName('edit_image')]: 'path',
  [assetToolName('generate_3d_model')]: 'path',
  [assetToolName('generate_sound')]: 'path',
  [assetToolName('generate_music')]: 'path',
  [assetToolName('convert_media')]: 'output',
};

/** Files a tool call writes to, absolute when cwd is known. Bash and read-only tools return []. */
export function pathsFromToolInput(
  name: string,
  input: Record<string, unknown>,
  cwd: string,
): string[] {
  const key = PATH_KEY[name];
  if (!key) return [];
  const v = input[key];
  if (typeof v !== 'string' || !v) return [];
  // An asset tool puts a bare name in the project's asset folder, wherever that is: no
  // placeholder for it. The written path comes from the tool result (assetResultPaths).
  if (name.startsWith(ASSET_TOOL_PREFIX) && !v.includes('/')) return [];
  return [resolveInCwd(v, cwd)];
}

const AssetResultBody = z.object({ path: z.string().min(1) });

/**
 * The file an asset tool really wrote, from its JSON result: the name may differ from
 * the request (asset folder, -2, .jpg). A refusal or an unreadable result wrote nothing.
 */
export function assetResultPaths(
  text: string,
  isError: boolean,
  cwd: string,
): string[] {
  if (isError) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return [];
  }
  const r = AssetResultBody.safeParse(raw);
  return r.success ? [resolveInCwd(r.data.path, cwd)] : [];
}

function pct(u: number): number {
  const v = u <= 1 ? u * 100 : u;
  return Math.round(v * 100) / 100;
}

interface Out {
  state: AdapterState;
  events: ProxyEvent[];
}

function oneLine(text: string): string {
  const line =
    text
      .trim()
      .split('\n')
      .find((l) => l.trim() !== '')
      ?.trim() ?? '';
  return line.length > ACTIVITY_CAP
    ? `${line.slice(0, ACTIVITY_CAP - 1).trimEnd()}…`
    : line;
}

function toolLine(name: string, input: Record<string, unknown>): string {
  for (const k of [
    'description',
    'command',
    'file_path',
    'path',
    'notebook_path',
    'pattern',
    'url',
    'query',
  ]) {
    const v = input[k];
    if (typeof v === 'string' && v.trim() !== '')
      return oneLine(`${name}: ${v}`);
  }
  return name;
}

function timeOf(ts: string | undefined, s: AdapterState): number | undefined {
  if (ts !== undefined) {
    const t = Date.parse(ts);
    if (Number.isFinite(t)) return t;
  }
  return s.now;
}

/** Every sub-agent card, in the main chat and in every sub-agent's chat. */
function* allCards(s: AdapterState): Generator<SubagentItem> {
  for (const it of s.items.values()) if (it.kind === 'subagent') yield it;
  for (const sub of s.sub?.values() ?? [])
    for (const it of sub.items.values()) if (it.kind === 'subagent') yield it;
}

function hasCard(s: AdapterState, id: string): boolean {
  for (const c of allCards(s)) if (c.id === id) return true;
  return false;
}

/** The card of an agent named by its agent id, task id or Agent tool_use id. */
function cardOfAgent(s: AdapterState, ref: string): string | undefined {
  if (ref === '') return undefined;
  for (const c of allCards(s))
    if (c.agentId === ref || c.taskId === ref || c.id === ref) return c.id;
  return undefined;
}

/** A card that runs again (a SendMessage resumed it): no end, and its clock restarts. */
function resume(c: SubagentItem, at: number | undefined): SubagentItem {
  if (c.status === 'running') return c;
  return {
    ...settle(c, 'running', at),
    ...(at !== undefined ? { startedAt: at } : {}),
  };
}

const sendMessageInput = z.object({
  to: z.string().catch(''),
  summary: z.string().optional().catch(undefined),
});

function subagentFromUse(
  id: string,
  turn: number,
  input: Record<string, unknown>,
  at: number | undefined,
): SubagentItem {
  const p = agentInput.safeParse(input);
  const d = p.success
    ? p.data
    : {
        description: '',
        prompt: '',
        subagent_type: undefined,
        model: undefined,
        run_in_background: undefined,
      };
  const bg = d.run_in_background === true || d.run_in_background === 'true';
  const prompt =
    d.prompt.length > PROMPT_CAP
      ? `${d.prompt.slice(0, PROMPT_CAP - 1)}…`
      : d.prompt;
  return {
    kind: 'subagent',
    id,
    turn,
    description: d.description || oneLine(d.prompt) || 'Sub-agent',
    prompt,
    ...(d.subagent_type ? { subagentType: d.subagent_type } : {}),
    ...(d.model ? { model: d.model } : {}),
    background: bg,
    status: 'running',
    ...(at !== undefined ? { startedAt: at } : {}),
    toolUses: 0,
  };
}

/** Settle a card: a status other than running stamps endedAt once. */
function settle(
  prev: SubagentItem,
  status: SubagentStatus,
  at: number | undefined,
): SubagentItem {
  if (status === 'running') {
    // Running again (a message after it stopped): the old end no longer holds.
    const { endedAt: _e, durationMs: _d, ...rest } = prev;
    void _e;
    void _d;
    return { ...rest, status };
  }
  const ended =
    prev.status === 'running' && at !== undefined ? { endedAt: at } : {};
  return { ...prev, status, ...ended };
}

/**
 * Update a sub-agent card wherever it lives: the main chat (an `items` event) or a
 * sub-agent's own chat when it was started by another sub-agent (a `subItems` event).
 */
function updateCard(
  s: AdapterState,
  id: string,
  fn: (c: SubagentItem) => SubagentItem,
): Out {
  return updateCards(s, (c) => c.id === id, fn);
}

/** Update every card matching `pred`, in the main chat and in every sub-agent's chat. */
function updateCards(
  s: AdapterState,
  pred: (c: SubagentItem) => boolean,
  fn: (c: SubagentItem) => SubagentItem,
): Out {
  const mainChanged: ChatItem[] = [];
  for (const it of s.items.values())
    if (it.kind === 'subagent' && pred(it)) mainChanged.push(fn(it));
  let out: Out = mainChanged.length
    ? withItems(s, mainChanged)
    : { state: s, events: [] };
  for (const [key, sub] of s.sub ?? []) {
    const changed: SubagentItem[] = [];
    for (const it of sub.items.values())
      if (it.kind === 'subagent' && pred(it)) changed.push(fn(it));
    if (!changed.length) continue;
    const items = new Map(sub.items);
    for (const c of changed) items.set(c.id, c);
    const all = new Map(out.state.sub);
    all.set(key, { ...sub, items });
    out = {
      state: { ...out.state, sub: all },
      events: [
        ...out.events,
        { type: 'subItems', toolUseId: key, items: changed },
      ],
    };
  }
  return out;
}

/** Tool calls of this chat that never got a result and no longer can. */
function stopRunningTools(s: AdapterState): Out {
  const changed: ChatItem[] = [];
  for (const it of s.items.values())
    if (it.kind === 'tool' && it.status === 'running')
      changed.push({ ...it, status: 'error', stopped: true });
  return changed.length ? withItems(s, changed) : { state: s, events: [] };
}

/** The process is gone: every tool call and card (main and nested) still running is stopped. */
export function stopRunning(s: AdapterState, at?: number): Out {
  const tools = stopRunningTools(s);
  return merge(
    tools,
    updateCards(
      tools.state,
      (c) => c.status === 'running',
      (c) => settle(c, 'stopped', at),
    ),
  );
}

/** Drop sub-agent adapters except running ones and the FINISHED_SUBS_KEPT most recently finished. */
export function pruneSubAdapters(s: AdapterState): AdapterState {
  if (!s.sub || s.sub.size <= FINISHED_SUBS_KEPT) return s;
  const cards = new Map<string, SubagentItem>();
  const collect = (items: Map<string, ChatItem>): void => {
    for (const it of items.values())
      if (it.kind === 'subagent') cards.set(it.id, it);
  };
  collect(s.items);
  for (const sub of s.sub.values()) collect(sub.items);
  const finished: { key: string; at: number; n: number }[] = [];
  const keep = new Set<string>();
  let n = 0;
  for (const key of s.sub.keys()) {
    const c = cards.get(key);
    if (c === undefined || c.status === 'running') keep.add(key);
    else finished.push({ key, at: c.endedAt ?? c.startedAt ?? 0, n });
    n++;
  }
  // Most recently finished first; on a tie, the one started later.
  finished.sort((a, b) => b.at - a.at || b.n - a.n);
  for (const f of finished.slice(0, FINISHED_SUBS_KEPT)) keep.add(f.key);
  if (keep.size === s.sub.size) return s;
  const sub = new Map([...s.sub].filter(([k]) => keep.has(k)));
  return { ...s, sub };
}

function merge(a: Out, b: Out): Out {
  return { state: b.state, events: [...a.events, ...b.events] };
}

function withItems(
  s: AdapterState,
  changed: ChatItem[],
  extra: Partial<AdapterState> = {},
): Out {
  const items = new Map(s.items);
  for (const it of changed) items.set(it.id, it);
  const events: ProxyEvent[] = changed.length
    ? [{ type: 'items', items: changed }]
    : [];
  return { state: { ...s, ...extra, items }, events };
}

// ---------- reducers per message type ----------

function subagentResult(
  prev: SubagentItem,
  text: string,
  isError: boolean,
  at: number | undefined,
): SubagentItem {
  const r = parseAgentToolResult(text);
  const id = r.agentId !== undefined ? { agentId: r.agentId } : {};
  if (r.launched && !isError) return { ...prev, ...id, background: true };
  const status: SubagentStatus = isError
    ? /interrupted/i.test(text)
      ? 'stopped'
      : 'failed'
    : 'done';
  const report = isError ? capReport(text) : r.report;
  return {
    ...settle(prev, status, at),
    ...id,
    ...(report !== undefined && report !== ''
      ? { report, activity: oneLine(report) }
      : {}),
    ...(r.toolUses !== undefined ? { toolUses: r.toolUses } : {}),
    ...(r.durationMs !== undefined ? { durationMs: r.durationMs } : {}),
  };
}

function onUser(s: AdapterState, raw: unknown): Out {
  const env = envelope.safeParse(raw);
  if (!env.success || env.data.parent_tool_use_id || env.data.parent_agent_id)
    return { state: s, events: [] };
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

  const at = timeOf(d.timestamp, s);
  const changed: ChatItem[] = [];
  // Cards a SendMessage in this record ran again: card id -> its one-line summary.
  const resumed = new Map<string, string | undefined>();
  let messaged = s.messaged;
  let text = '';
  if (typeof content === 'string') text = content;
  else {
    for (const b of blocksOf(content)) {
      const tr = toolResultBlock.safeParse(b);
      if (tr.success) {
        const prev = s.items.get(tr.data.tool_use_id);
        if (prev?.kind === 'subagent') {
          changed.push(
            subagentResult(
              prev,
              resultTextOf(tr.data.content),
              tr.data.is_error === true,
              at,
            ),
          );
          continue;
        }
        if (prev?.kind === 'tool') {
          const resultText = resultTextOf(tr.data.content);
          if (prev.name === SEND_MESSAGE && tr.data.is_error !== true) {
            const agent = parseResumedAgentId(resultText);
            const card =
              (agent !== undefined ? cardOfAgent(s, agent) : undefined) ??
              s.messaged?.get(prev.id);
            if (card !== undefined) {
              messaged = new Map(messaged);
              messaged.set(prev.id, card);
              if (agent !== undefined)
                resumed.set(
                  card,
                  sendMessageInput.safeParse(prev.input).data?.summary,
                );
            }
          }
          const { stopped: _s, ...tool } = prev;
          void _s;
          changed.push({
            ...tool,
            status: tr.data.is_error ? 'error' : 'done',
            ...(tr.data.is_error === true && INTERRUPTED.test(resultText)
              ? { stopped: true }
              : {}),
            ...toolOutput(tr.data.content),
            ...(prev.name.startsWith(ASSET_TOOL_PREFIX)
              ? {
                  paths: assetResultPaths(
                    resultText,
                    tr.data.is_error === true,
                    s.cwd ?? '',
                  ),
                }
              : {}),
          });
        }
        continue;
      }
    }
    text = userPartText(
      blocksOf(content).flatMap((b) => {
        const part = UserPart.safeParse(b).data;
        return part &&
          ['text', 'image', 'document', 'audio'].includes(part.type ?? '')
          ? [part]
          : [];
      }),
    );
  }

  const withResumes = (o: Out): Out => {
    let out: Out =
      messaged === o.state.messaged
        ? o
        : { ...o, state: { ...o.state, ...(messaged ? { messaged } : {}) } };
    for (const [id, summary] of resumed)
      out = merge(
        out,
        updateCard(out.state, id, (c) => ({
          ...resume(c, at),
          ...(summary ? { activity: oneLine(summary) } : {}),
        })),
      );
    return out;
  };

  // A background sub-agent ended: status for its card, never a user message.
  if (isTaskNotificationText(text)) {
    const n = parseTaskNotification(text);
    const base = withResumes(
      changed.length ? withItems(s, changed) : { state: s, events: [] },
    );
    if (n === null) return base;
    const ids = new Set(n.taskIds);
    // A resumed run notifies under the SendMessage that resumed it: that is the agent's card.
    const target =
      n.toolUseId !== undefined
        ? (base.state.messaged?.get(n.toolUseId) ?? n.toolUseId)
        : undefined;
    // By tool-use id when the notice names a card; else by the task id, which for agents is the agent id.
    const match = (c: SubagentItem): boolean =>
      target !== undefined && hasCard(base.state, target)
        ? c.id === target
        : ids.has(c.agentId ?? '') || ids.has(c.taskId ?? '');
    const single = n.taskIds.length === 1 ? n.taskIds[0] : undefined;
    return merge(
      base,
      updateCards(base.state, match, (c) => ({
        ...settle(c, n.status, at),
        ...(single !== undefined && c.taskId === undefined
          ? { taskId: single }
          : {}),
        ...(n.result !== undefined
          ? { report: n.result, activity: oneLine(n.result) }
          : {}),
        ...(n.toolUses !== undefined ? { toolUses: n.toolUses } : {}),
        ...(n.durationMs !== undefined ? { durationMs: n.durationMs } : {}),
      })),
    );
  }

  // A compaction summary that lost its flags on the way (live stream) is still not a prompt.
  if (!injected && text.trim() && !isInjectedUserText(text) && env.data.uuid) {
    const turn = s.turn + 1;
    const r = withItems(s, [{ kind: 'user', id: env.data.uuid, turn, text }], {
      turn,
    });
    return withResumes(r);
  }
  return withResumes(
    changed.length ? withItems(s, changed) : { state: s, events: [] },
  );
}

function onAssistant(prev: AdapterState, raw: unknown): Out {
  const env = envelope.safeParse(raw);
  if (!env.success || env.data.parent_tool_use_id || env.data.parent_agent_id)
    return { state: prev, events: [] };
  const body = messageBody.safeParse(env.data.message);
  if (!body.success) return { state: prev, events: [] };
  // Every call of a message is answered before the next message, so one still open
  // when a newer message arrives was cut off (its process ended, then it resumed).
  const { id: messageId } = body.data;
  const cut =
    messageId !== undefined &&
    prev.messageId !== undefined &&
    messageId !== prev.messageId
      ? stopRunningTools(prev)
      : { state: prev, events: [] };
  const s: AdapterState =
    messageId === undefined ? cut.state : { ...cut.state, messageId };

  const changed: ChatItem[] = [];
  let messaged = s.messaged;
  let textN = 0;
  for (const b of blocksOf(body.data.content)) {
    const tb = textBlock.safeParse(b);
    if (tb.success) {
      if (env.data.uuid && tb.data.text.trim()) {
        const id = textN === 0 ? env.data.uuid : `${env.data.uuid}:${textN}`;
        changed.push({
          kind: 'assistant',
          id,
          turn: s.turn,
          text: tb.data.text,
          ...(tb.data.citations?.length
            ? { blocks: toolOutput(tb.data.citations).blocks }
            : {}),
        });
      }
      textN++;
      continue;
    }
    const tu = toolUseBlock.safeParse(b);
    if (!tu.success && env.data.uuid) {
      const details = toolOutput([b]);
      if (details.blocks?.length || details.resultText) {
        changed.push({
          kind: 'assistant',
          id: env.data.uuid + ':block:' + String(textN++),
          turn: s.turn,
          text: details.blocks ? '' : (details.resultText ?? ''),
          ...(details.blocks ? { blocks: details.blocks } : {}),
        });
      }
    }
    if (
      tu.success &&
      !s.items.has(tu.data.id) &&
      AGENT_TOOLS.has(tu.data.name)
    ) {
      changed.push(
        subagentFromUse(
          tu.data.id,
          s.turn,
          tu.data.input,
          timeOf(env.data.timestamp, s),
        ),
      );
      continue;
    }
    if (tu.success && !s.items.has(tu.data.id)) {
      if (tu.data.name === SEND_MESSAGE) {
        const card = cardOfAgent(
          s,
          sendMessageInput.safeParse(tu.data.input).data?.to ?? '',
        );
        if (card !== undefined) {
          messaged = new Map(messaged);
          messaged.set(tu.data.id, card);
        }
      }
      changed.push({
        kind: 'tool',
        id: tu.data.id,
        turn: s.turn,
        name: tu.data.name,
        input: cleanInput(tu.data.input),
        status: 'running',
        paths: pathsFromToolInput(tu.data.name, tu.data.input, s.cwd ?? ''),
      });
    }
  }

  const r = withItems(s, changed, {
    streaming: '',
    ...(messaged ? { messaged } : {}),
  });
  if (s.streaming !== '') r.events.push({ type: 'streaming', text: '' });
  return { state: r.state, events: [...cut.events, ...r.events] };
}

function onStream(s: AdapterState, raw: unknown): Out {
  const p = streamEvent.safeParse(raw);
  if (!p.success || p.data.parent_tool_use_id) return { state: s, events: [] };
  const streaming = s.streaming + p.data.event.delta.text;
  return {
    state: { ...s, streaming },
    events: [{ type: 'streaming', text: streaming }],
  };
}

function onResult(before: AdapterState, raw: unknown): Out {
  const cut = stopRunningTools(before);
  const s = cut.state;
  const p = resultMsg.safeParse(raw);
  const costUsd = p.success ? p.data.total_cost_usd : undefined;
  const paths = new Set<string>();
  for (const it of s.items.values()) {
    if (it.turn !== s.turn) continue;
    if (it.kind === 'tool') for (const x of it.paths) paths.add(x);
  }
  const end: ChatItem = {
    kind: 'turnEnd',
    id: `turnEnd-${s.turn}`,
    turn: s.turn,
    ...(costUsd !== undefined ? { costUsd } : {}),
    paths: [...paths],
  };
  const extra: ChatItem[] = [];
  const result = p.data;
  if (result) {
    const notes: string[] = [];
    if (result.is_error || result.subtype?.startsWith('error'))
      notes.push(
        'Claude failed to finish this turn (' +
          (result.subtype ?? 'error').replaceAll('_', ' ') +
          ').',
        ...result.errors.map(maskDetails),
      );
    if (
      result.stop_reason &&
      ['refusal', 'max_tokens', 'model_context_window_exceeded'].includes(
        result.stop_reason,
      )
    )
      notes.push('Stopped · ' + result.stop_reason.replaceAll('_', ' '));
    if (result.permission_denials.length)
      notes.push(
        'Permission denied · ' +
          [...new Set(result.permission_denials.map((x) => x.tool_name))].join(
            ', ',
          ),
      );
    const sameTurn = [...s.items.values()].filter(
      (i) => i.turn === s.turn && i.kind === 'assistant',
    );
    if (result.result && sameTurn.length === 0)
      notes.push(maskDetails(result.result));
    if (result.structured_output != null) {
      const json = JSON.stringify(result.structured_output, null, 2);
      if (
        !sameTurn.some((i) => i.kind === 'assistant' && i.text.includes(json))
      )
        notes.push(['```json', maskDetails(json), '```'].join('\n'));
    }
    if (notes.length)
      extra.push({
        kind: 'assistant',
        turn: s.turn,
        id: 'outcome-' + String(s.turn),
        text: notes.join('\n\n'),
      });
  }
  const r = withItems(s, [...extra, end], { streaming: '' });
  if (s.streaming !== '') r.events.push({ type: 'streaming', text: '' });
  return { state: r.state, events: [...cut.events, ...r.events] };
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
  return Object.keys(usage).length
    ? { state: s, events: [{ type: 'usage', usage }] }
    : { state: s, events: [] };
}

function cardForTask(
  s: AdapterState,
  taskId: string,
  toolUseId: string | undefined,
): string | undefined {
  if (toolUseId !== undefined) {
    const via = s.messaged?.get(toolUseId);
    if (via !== undefined) return via;
    if (hasCard(s, toolUseId)) return toolUseId;
  }
  return s.tasks?.get(taskId) ?? cardOfAgent(s, taskId) ?? toolUseId;
}

// Some SDK processes report background agents without a matching Agent block.
// Reconcile those cards by task id without replacing foreground tool history.
function onBackground(
  s: AdapterState,
  msg: Extract<SDKMessage, { subtype: 'background_tasks_changed' }>,
): Out {
  const now = s.now;
  const live = msg.tasks.filter((t) => !t.ambient);
  const ids = new Set(live.map((t) => t.task_id));
  const additions: ChatItem[] = [];
  const tasks = new Map(s.tasks);
  for (const task of live) {
    if (cardOfAgent(s, task.task_id) || tasks.has(task.task_id)) continue;
    const id = 'background-' + task.task_id;
    tasks.set(task.task_id, id);
    additions.push({
      kind: 'subagent',
      id,
      turn: s.turn,
      taskId: task.task_id,
      background: true,
      description: oneLine(task.description),
      subagentType: task.subagent_type ?? task.task_type,
      status: 'running',
      toolUses: 0,
      prompt: '',
      ...(now !== undefined ? { startedAt: now } : {}),
    });
  }
  const changed = updateCards(
    { ...s, tasks },
    (a) => a.id.startsWith('background-') && a.taskId !== undefined,
    (a) =>
      ids.has(a.taskId ?? '')
        ? resume(a, now)
        : a.status === 'running'
          ? settle(a, 'done', now)
          : a,
  );
  const next = withItems(changed.state, additions);
  return { state: next.state, events: [...changed.events, ...next.events] };
}
function onTaskSystem(s: AdapterState, raw: unknown): Out | null {
  const started = taskStarted.safeParse(raw);
  if (started.success) {
    const d = started.data;
    const id = cardForTask(s, d.task_id, d.tool_use_id);
    if (id === undefined) return { state: s, events: [] };
    const tasks = new Map(s.tasks);
    tasks.set(d.task_id, id);
    // A task that starts on a card that had ended is that agent resumed.
    return updateCard({ ...s, tasks }, id, (c) => ({
      ...resume(c, s.now),
      taskId: d.task_id,
      ...(d.subagent_type ? { subagentType: d.subagent_type } : {}),
      ...(d.is_backgrounded !== undefined
        ? { background: d.is_backgrounded || c.background }
        : {}),
    }));
  }
  const progress = taskProgress.safeParse(raw);
  if (progress.success) {
    const d = progress.data;
    const id = cardForTask(s, d.task_id, d.tool_use_id);
    if (id === undefined) return { state: s, events: [] };
    const activity = d.summary ?? d.last_tool_name;
    return updateCard(s, id, (c) => ({
      ...c,
      ...(d.usage ? { toolUses: Math.max(c.toolUses, d.usage.tool_uses) } : {}),
      ...(activity ? { activity: oneLine(activity) } : {}),
    }));
  }
  const updated = taskUpdated.safeParse(raw);
  if (updated.success) {
    const id = s.tasks?.get(updated.data.task_id);
    const raw = updated.data.patch.status;
    const status =
      raw === undefined
        ? null
        : raw === 'killed'
          ? 'stopped'
          : notificationStatus(raw);
    if (id === undefined || status === null) return { state: s, events: [] };
    return updateCard(s, id, (c) => settle(c, status, s.now));
  }
  const note = taskNotification.safeParse(raw);
  if (note.success) {
    const d = note.data;
    const id = cardForTask(s, d.task_id, d.tool_use_id);
    const status = notificationStatus(d.status);
    if (id === undefined || status === null) return { state: s, events: [] };
    return updateCard(s, id, (c) => ({
      ...settle(c, status, s.now),
      taskId: c.taskId ?? d.task_id,
      ...(d.usage
        ? {
            toolUses: Math.max(c.toolUses, d.usage.tool_uses),
            durationMs: d.usage.duration_ms,
          }
        : {}),
    }));
  }
  return null;
}

function onSystem(s: AdapterState, raw: unknown): Out {
  const task = onTaskSystem(s, raw);
  if (task !== null) return task;
  const p = initMsg.safeParse(raw);
  if (!p.success) return { state: s, events: [] };
  return {
    state: p.data.cwd ? { ...s, cwd: p.data.cwd } : s,
    events: [
      {
        type: 'meta',
        slashCommands: p.data.slash_commands,
        model: p.data.model,
        ...(p.data.claude_code_version !== undefined
          ? { cliVersion: p.data.claude_code_version }
          : {}),
      },
    ],
  };
}

function reduceUnknown(s: AdapterState, msg: unknown): Out {
  const t = typeOnly.safeParse(msg);
  if (!t.success) return { state: s, events: [] };
  if (t.data.type === 'user' || t.data.type === 'assistant') {
    const p = parentOf.safeParse(msg);
    if (p.success) return onSubMessage(s, p.data.parent_tool_use_id, msg);
  }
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

/**
 * A message of a sub-agent: reduce it in that sub-agent's own adapter (published as
 * `subItems`, never into the main chat) and move its card's tool count and activity.
 */
function onSubMessage(s: AdapterState, viaId: string, msg: unknown): Out {
  if (typeof msg !== 'object' || msg === null) return { state: s, events: [] };
  // A resumed agent's messages may name the SendMessage that resumed it.
  const parentId = s.messaged?.get(viaId) ?? viaId;
  const prev = s.sub?.get(parentId) ?? {
    ...initialAdapterState(),
    ...(s.cwd !== undefined ? { cwd: s.cwd } : {}),
  };
  const inner = reduceUnknown(
    { ...prev, ...(s.now !== undefined ? { now: s.now } : {}) },
    { ...msg, parent_tool_use_id: null, parent_agent_id: null },
  );
  // Kept and sent trimmed, at most SUB_ITEMS_MAX per sub-agent.
  const items = new Map(inner.state.items);
  const trimmedEvents: ChatItem[][] = [];
  for (const e of inner.events) {
    if (e.type !== 'items') continue;
    const t = e.items.map(trimItem);
    for (const it of t) items.set(it.id, it);
    trimmedEvents.push(t);
  }
  let dropped = inner.state.dropped ?? 0;
  for (const k of items.keys()) {
    if (items.size <= SUB_ITEMS_MAX) break;
    items.delete(k);
    dropped++;
  }
  const sub = new Map(s.sub);
  sub.set(parentId, { ...inner.state, items, ...(dropped ? { dropped } : {}) });
  let out: Out = { state: { ...s, sub }, events: [] };
  let newTools = 0;
  let activity: string | undefined;
  for (const t of trimmedEvents) {
    out.events.push({ type: 'subItems', toolUseId: parentId, items: t });
    for (const it of t) {
      if (prev.items.has(it.id)) continue;
      if (it.kind === 'tool') {
        newTools++;
        activity = toolLine(it.name, it.input);
      } else if (it.kind === 'subagent') {
        newTools++;
        activity = oneLine(`Agent: ${it.description}`);
      } else if (it.kind === 'assistant') {
        activity = oneLine(it.text);
      }
    }
  }
  if (newTools > 0 || activity !== undefined) {
    out = merge(
      out,
      updateCard(out.state, parentId, (c) => ({
        ...c,
        toolUses: c.toolUses + newTools,
        ...(activity !== undefined && activity !== '' ? { activity } : {}),
      })),
    );
  }
  return out;
}

/** Fold one SDK message into the adapter state. Never throws; unknown messages are ignored. */
export function reduceSdkMessage(
  s: AdapterState,
  msg: SDKMessage,
  now?: number,
): Out {
  const notice = (text: string, warning = false): Out => {
    const out = withItems(s, [
      {
        kind: 'assistant',
        id: 'notice-' + String(msg.uuid ?? s.items.size),
        turn: s.turn,
        text,
      },
    ]);
    if (warning) out.events.push({ type: 'warning', text });
    return out;
  };
  if (
    msg.type === 'conversation_reset' &&
    z.string().min(1).safeParse(msg.new_conversation_id).success
  ) {
    const fresh = initialAdapterState(s.turn);
    if (s.cwd) fresh.cwd = s.cwd;
    return { state: fresh, events: [{ type: 'reset' }] };
  }
  if (msg.type === 'auth_status' && msg.error)
    return notice('Claude authentication failed. Sign in again.', true);
  if (msg.type === 'system')
    switch (msg.subtype) {
      case 'background_tasks_changed':
        return onBackground(
          { ...s, ...(now === undefined ? {} : { now }) },
          msg,
        );
      case 'session_writes_lost':
        return notice(
          'Claude could not save ' +
            ((Array.isArray(msg.lost) && msg.lost.join(' and ')) ||
              'session data') +
            '. Check disk space and quota. Reloading may lose messages.',
          true,
        );
      case 'local_command_output':
        if (msg.content) return notice(maskDetails(msg.content));
        break;
      case 'permission_denied':
        return notice('Permission denied · ' + msg.tool_name);
      case 'api_retry':
        return notice(
          'Claude is retrying the request · ' +
            String(msg.attempt) +
            ' of ' +
            String(msg.max_retries),
        );
      case 'model_refusal_no_fallback':
        return notice('The model declined this request.');
      case 'model_refusal_fallback':
        return notice(
          'The model declined this request. Claude is trying a fallback model.',
        );
    }
  return reduceUnknown(now !== undefined ? { ...s, now } : s, msg);
}

/** Fold one stored transcript line (user / assistant records only; everything else is skipped). */
export function reduceTranscriptRecord(
  s: AdapterState,
  rec: unknown,
): AdapterState {
  const t = typeOnly.safeParse(rec);
  if (!t.success || (t.data.type !== 'user' && t.data.type !== 'assistant'))
    return s;
  return reduceUnknown(s, rec).state;
}

/** Walks a transcript with the live numbering; `visit` sees each message and the state after it. */
function walkHistory(
  msgs: SessionMessage[],
  cwd: string | undefined,
  visit?: (m: SessionMessage, s: AdapterState) => void,
): AdapterState {
  let s: AdapterState = { ...initialAdapterState(), ...(cwd ? { cwd } : {}) };
  const turns = ownTurnCounter();
  for (const raw of msgs) {
    if (raw.type !== 'user' && raw.type !== 'assistant') continue;
    const m = typedCommand(raw);
    if (turns(m)) s = { ...s, turn: s.turn + 1 };
    s = reduceUnknown(s, m).state;
    visit?.(raw, s);
  }
  return s;
}

/** Rebuild chat items from a stored transcript (getSessionMessages). Same reducer as the live path. */
export function itemsFromHistory(
  msgs: SessionMessage[],
  cwd?: string,
): { items: ChatItem[]; turn: number } {
  const s = walkHistory(msgs, cwd);
  return { items: [...s.items.values()], turn: s.turn };
}

/** The uuid of the last message of turn `turn` (UI numbering), or null if there is no such turn. */
export function lastUuidOfTurn(
  msgs: SessionMessage[],
  turn: number,
): string | null {
  let found: string | null = null;
  walkHistory(msgs, undefined, (m, s) => {
    if (s.turn === turn) found = m.uuid;
  });
  return found;
}

/** The last assistant text after turn `turn` (UI numbering), or '' when there is none. */
export function lastAssistantTextAfterTurn(
  msgs: SessionMessage[],
  turn: number,
): string {
  let found = '';
  walkHistory(msgs, undefined, (m, s) => {
    if (s.turn <= turn || m.type !== 'assistant') return;
    const msg = z.object({ content: z.unknown() }).safeParse(m.message);
    if (!msg.success) return;
    const text = resultTextOf(msg.data.content).trim();
    if (text) found = text;
  });
  return found;
}

/**
 * A local slash command the app sent ("/model opus") was its own turn live, but the
 * transcript keeps only the CLI's `<command-name>` record: read it back as the text
 * that was typed so reopened turns are numbered as they were live.
 */
function typedCommand(m: SessionMessage): SessionMessage {
  if (m.type !== 'user') return m;
  const msg = m.message as { content?: unknown } | null | undefined;
  const content = msg?.content;
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content) && content.length === 1
        ? (textBlock.safeParse(content[0]).data?.text ?? '')
        : '';
  const typed = localCommandText(text);
  if (typed === null) return m;
  return { ...m, message: { ...(msg as object), content: typed } };
}

/**
 * A transcript has no result records, so reopened history has no turn rows. Adds a
 * turnEnd row right after the last item of each turn in `ends` (turns that have a
 * snapshot end ref); a turn with no items or with a row already is left alone.
 */
export function turnEndsFromHistory(
  items: ChatItem[],
  ends: { turn: number; paths: string[] }[],
): ChatItem[] {
  const lastIndex = new Map<number, number>();
  const hasRow = new Set<number>();
  items.forEach((it, i) => {
    if (it.kind === 'turnEnd') hasRow.add(it.turn);
    else lastIndex.set(it.turn, i);
  });
  const after = new Map<number, ChatItem>();
  for (const e of ends) {
    const at = lastIndex.get(e.turn);
    if (at === undefined || hasRow.has(e.turn)) continue;
    after.set(at, {
      kind: 'turnEnd',
      id: `turnEnd-${e.turn}`,
      turn: e.turn,
      paths: e.paths,
    });
  }
  const out: ChatItem[] = [];
  items.forEach((it, i) => {
    out.push(it);
    const row = after.get(i);
    if (row) out.push(row);
  });
  return out;
}

const historyRecord = z.object({
  type: z.string(),
  parent_tool_use_id: z.string().nullish(),
  message: z
    .object({ content: z.union([z.string(), z.array(z.unknown())]) })
    .nullish(),
});
const toolUseId = z.object({ type: z.literal('tool_use'), id: z.string() });
const toolResultId = z.object({
  type: z.literal('tool_result'),
  tool_use_id: z.string(),
});
const textOf = z.object({ type: z.literal('text'), text: z.string() });

/**
 * The live proxy numbers a turn Claude starts by itself (a background agent's notice
 * arrives while idle) as n+1. A transcript has no result records, so: the main thread
 * had answered with no tool open, a notice came, and then Claude speaks. Returns true
 * for the record that starts such a turn.
 */
function ownTurnCounter(): (rec: unknown) => boolean {
  const open = new Set<string>();
  let ended = false;
  let notified = false;
  return (rec) => {
    const r = historyRecord.safeParse(rec);
    if (!r.success || (r.data.parent_tool_use_id ?? null) !== null)
      return false;
    const content = r.data.message?.content ?? [];
    const blocks =
      typeof content === 'string' ? [{ type: 'text', text: content }] : content;
    if (r.data.type === 'assistant') {
      const starts = notified;
      notified = false;
      let uses = 0;
      for (const b of blocks) {
        const t = toolUseId.safeParse(b);
        if (t.success) {
          open.add(t.data.id);
          uses++;
        }
      }
      ended = uses === 0 && open.size === 0;
      return starts;
    }
    let results = 0;
    let text = '';
    for (const b of blocks) {
      const t = toolResultId.safeParse(b);
      if (t.success) {
        open.delete(t.data.tool_use_id);
        results++;
      }
      const x = textOf.safeParse(b);
      if (x.success) text += x.data.text;
    }
    if (isTaskNotificationText(text)) {
      if (ended && open.size === 0) notified = true;
    } else if (results > 0 || text !== '') {
      ended = false;
      notified = false;
    }
    return false;
  };
}
