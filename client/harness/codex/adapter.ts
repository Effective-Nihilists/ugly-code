import { CODEX_RETRY_PREFIX } from '../../../shared/harness/codexRetry';
import { userPartText } from '../../../shared/harness/chatFiles';
// Pure reducer: `codex app-server` notifications and history turns -> UI
// ChatItems and ProxyEvents, the Codex twin of claude/adapter.ts. No I/O:
// everything arrives already parsed by protocol.ts, and anything unknown is
// skipped, never thrown.
//
// Tool items reuse Claude's tool names and input keys so toolText, FileLink and
// sessionAssets treat them alike: Bash {command, cwd}, Edit/Write {file_path},
// Read {file_path}, WebSearch {query}, mcp__<server>__<tool>.
//
// Sub-agents: a collabAgentToolCall spawnAgent becomes one SubagentItem per
// receiver thread. Every notification from a sub-agent thread goes to that
// card's own chat (`subItems`), never the main chat or the stream.
import { toolOutput } from '../toolOutput';
import { cleanInput, scrub } from '../../../shared/harness/richOutput';
import { generatedImage } from './generatedImage';
import { resolveInCwd } from '../../../shared/harness/paths';
import type {
  ChatItem,
  ProxyEvent,
  SubagentItem,
  SubagentStatus,
  UsageInfo,
} from '../../../shared/harness/types';
import { SUB_ITEMS_MAX } from '../claude/adapter';
import { capReport } from '../claude/subagentText';
import { trimItem } from '../claude/trimItems';
import type {
  CodexNotification,
  CollabAgentState,
  RateLimitWindow,
  ThreadItem,
  ThreadItemOf,
  Turn,
} from './protocol';

/** One sub-agent's own chat, keyed by its card id. */
interface SubStore {
  items: Map<string, ChatItem>;
  turn: number;
  /** Oldest items dropped to stay under SUB_ITEMS_MAX. */
  dropped?: number;
}

export interface CodexState {
  /** The session's own thread. Unset: every thread that is not a known sub-agent counts as main. */
  threadId?: string;
  /** Main chat items, in order. */
  items: Map<string, ChatItem>;
  streaming: string;
  /** The agentMessage item `streaming` belongs to. */
  streamingItemId?: string;
  /** Sub-agent thread id -> its card id. */
  subThreads: Map<string, string>;
  /** Card id -> that sub-agent's chat. */
  sub: Map<string, SubStore>;
  /** Notifications of threads not known yet (a sub-agent speaking before its spawn item completes). */
  early: Map<string, CodexNotification[]>;
}

export interface CodexContext {
  /** Our turn number for main-thread items. */
  turn: number;
  /** Epoch ms. */
  now: number;
  /** Project directory: relative paths resolve against it. */
  cwd: string;
}

interface Out {
  state: CodexState;
  events: ProxyEvent[];
}

/** Internal context: history has no clock (item times are used instead). */
interface Ctx {
  turn: number;
  now: number | undefined;
  cwd: string;
}

type Loc = { kind: 'main' } | { kind: 'sub'; cardId: string };

const MAIN: Loc = { kind: 'main' };
/** Same caps as Claude's adapter. */
const RESULT_TEXT_CAP = 2000;
const PROMPT_CAP = 4000;
const ACTIVITY_CAP = 160;
/** Early notifications kept per unknown thread, and unknown threads kept. */
const EARLY_PER_THREAD = 200;
const EARLY_THREADS = 16;

export function initialCodexState(
  opts: { threadId?: string } = {},
): CodexState {
  return {
    ...(opts.threadId !== undefined ? { threadId: opts.threadId } : {}),
    items: new Map(),
    streaming: '',
    subThreads: new Map(),
    sub: new Map(),
    early: new Map(),
  };
}

// ---------- text helpers ----------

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
  for (const k of ['command', 'file_path', 'path', 'url', 'query']) {
    const v = input[k];
    if (typeof v === 'string' && v.trim() !== '')
      return oneLine(`${name}: ${v}`);
  }
  return name;
}

/**
 * Codex reports a command as the shell line it ran (`/bin/zsh -lc 'ls -la'`).
 * Show what the model asked for; anything else passes through.
 */
export function unwrapShell(command: string): string {
  const m = /^\S*?\b(?:ba|z)?sh\s+-l?c\s+([\s\S]+)$/.exec(command.trim());
  if (!m?.[1]) return command;
  const arg = m[1];
  if (arg.length >= 2 && arg.startsWith("'") && arg.endsWith("'"))
    return arg.slice(1, -1).replace(/'(?:\\''|"'"')'/g, "'");
  if (arg.length >= 2 && arg.startsWith('"') && arg.endsWith('"'))
    return arg.slice(1, -1).replace(/\\(["\\$`])/g, '$1');
  return arg;
}

function toolStatus(
  status: string | undefined,
  phase: 'started' | 'completed',
): 'running' | 'done' | 'error' {
  if (status === 'failed' || status === 'declined') return 'error';
  if (status === 'completed') return 'done';
  if (status === 'inProgress') return 'running';
  return phase === 'completed' ? 'done' : 'running';
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// ---------- item mapping ----------

/** The chat row for a thread item; null for items not shown (reasoning, collab, unknown). */
function mapItem(
  it: ThreadItem,
  turn: number,
  cwd: string,
  phase: 'started' | 'completed',
): ChatItem | null {
  switch (it.type) {
    case 'userMessage': {
      const text = userPartText(it.content);
      return text.trim() ? { kind: 'user', id: it.id, turn, text } : null;
    }
    case 'agentMessage':
      return it.text.trim()
        ? { kind: 'assistant', id: it.id, turn, text: it.text }
        : null;
    case 'plan':
      return it.text.trim()
        ? { kind: 'assistant', id: it.id, turn, text: it.text }
        : null;
    case 'enteredReviewMode':
    case 'exitedReviewMode':
      return phase === 'completed'
        ? {
            kind: 'assistant',
            id: it.id,
            turn,
            text:
              (it.type === 'enteredReviewMode'
                ? '**Review started**'
                : '**Review findings**') +
              '\n\n' +
              it.review,
          }
        : null;
    case 'sleep':
    case 'hookPrompt':
      return {
        kind: 'tool',
        id: it.id,
        turn,
        name: it.type === 'sleep' ? 'Wait' : 'Hook',
        input: it.type === 'sleep' ? { durationMs: it.durationMs } : {},
        status: phase === 'started' ? 'running' : 'done',
        paths: [],
      };
    case 'functionCallOutput':
      return {
        kind: 'tool',
        id: it.id,
        turn,
        name: it.name,
        input: {},
        status: 'done',
        paths: [],
        ...toolOutput(it.output),
      };
    case 'dynamicToolCall':
      return {
        kind: 'tool',
        id: it.id,
        turn,
        name: [it.namespace, it.tool].filter(Boolean).join('.'),
        input: cleanInput(isRecord(it.arguments) ? it.arguments : {}),
        status:
          it.success === false
            ? 'error'
            : toolStatus(it.status ?? undefined, phase),
        paths: [],
        ...toolOutput(it.contentItems),
      };
    case 'other':
      return phase === 'completed' &&
        it.id &&
        !['reasoning', 'hookPrompt'].includes(it.rawType)
        ? {
            kind: 'assistant',
            id: it.id,
            turn,
            text:
              'Unsupported Codex activity (' +
              it.rawType.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) +
              ').',
          }
        : null;
    case 'contextCompaction':
      return phase === 'completed'
        ? { kind: 'assistant', id: it.id, turn, text: 'Context compacted.' }
        : null;
    case 'commandExecution': {
      let status = toolStatus(it.status, phase);
      if (status === 'done' && it.exitCode != null && it.exitCode !== 0)
        status = 'error';
      const out = it.aggregatedOutput ?? '';
      return {
        kind: 'tool',
        id: it.id,
        turn,
        name: 'Bash',
        input: {
          command: scrub(unwrapShell(it.command)),
          ...(it.cwd ? { cwd: it.cwd } : {}),
        },
        status,
        ...toolOutput(out, undefined, true),
        paths: [],
      };
    }
    case 'fileChange': {
      if (it.changes.length === 0) return null;
      const changes = it.changes.map((c) => ({
        path: resolveInCwd(c.path, cwd),
        kind: c.kind.type,
      }));
      const paths: string[] = [];
      for (const c of it.changes) {
        paths.push(resolveInCwd(c.path, cwd));
        if (c.kind.move_path) paths.push(resolveInCwd(c.kind.move_path, cwd));
      }
      return {
        kind: 'tool',
        id: it.id,
        turn,
        name: changes.every((c) => c.kind === 'add') ? 'Write' : 'Edit',
        input: { file_path: changes[0]?.path ?? '', changes },
        status: toolStatus(it.status, phase),
        paths: [...new Set(paths)],
        ...toolOutput(it.changes.flatMap((c) => (c.diff ? [c.diff] : []))),
      };
    }
    case 'mcpToolCall': {
      return {
        kind: 'tool',
        id: it.id,
        turn,
        name: `mcp__${it.server}__${it.tool}`,
        input: isRecord(it.arguments) ? cleanInput(it.arguments) : {},
        status: it.error ? 'error' : toolStatus(it.status, phase),
        ...toolOutput(
          [
            ...(it.result?.content ?? []),
            ...(it.error ? [it.error.message] : []),
          ],
          it.result?.structuredContent,
        ),
        paths: [],
      };
    }
    case 'webSearch': {
      const query =
        [it.query, it.action?.query, it.action?.url].find(
          (v): v is string => typeof v === 'string' && v !== '',
        ) ?? '';
      return {
        kind: 'tool',
        id: it.id,
        turn,
        name: 'WebSearch',
        input: cleanInput({
          query,
          ...(it.action?.url ? { url: it.action.url } : {}),
          ...(it.action?.queries ? { queries: it.action.queries } : {}),
        }),
        status: phase === 'completed' ? 'done' : 'running',
        paths: [],
      };
    }
    case 'imageGeneration':
      return phase === 'completed' ? generatedImage(it, turn) : null;
    case 'imageView':
      return {
        kind: 'tool',
        id: it.id,
        turn,
        name: 'Read',
        input: { file_path: resolveInCwd(it.path, cwd) },
        status: phase === 'completed' ? 'done' : 'running',
        paths: [],
      };
    default:
      // reasoning, collabAgentToolCall (handled apart) and unknown items.
      return null;
  }
}

// ---------- sub-agent cards ----------

function agentStatus(
  st: CollabAgentState,
  prev: SubagentStatus | undefined,
): SubagentStatus | null {
  switch (st.status) {
    case 'pendingInit':
    case 'running':
      return 'running';
    case 'completed':
      return 'done';
    case 'errored':
    case 'notFound':
      return 'failed';
    case 'interrupted':
      return 'stopped';
    case 'shutdown':
      // Closing a finished agent leaves its outcome alone.
      return prev === undefined || prev === 'running' ? 'stopped' : null;
    default:
      return null;
  }
}

/** A card moved to `status`; leaving running stamps endedAt once. */
function settle(
  prev: SubagentItem,
  status: SubagentStatus,
  at: number | undefined,
): SubagentItem {
  if (status === 'running') {
    const { endedAt: _e, durationMs: _d, ...rest } = prev;
    void _e;
    void _d;
    return { ...rest, status };
  }
  const ended =
    prev.status === 'running' && at !== undefined ? { endedAt: at } : {};
  return { ...prev, status, ...ended };
}

/** The card after an agent state report, or null when nothing changes. */
function applyAgentState(
  c: SubagentItem,
  st: CollabAgentState,
  at: number | undefined,
): SubagentItem | null {
  const status = agentStatus(st, c.status);
  if (status === null) return null;
  const msg = st.message?.trim() ?? '';
  const report = status !== 'running' && msg !== '' ? capReport(msg) : '';
  if (status === c.status && (report === '' || report === c.report))
    return null;
  return {
    ...settle(c, status, at),
    ...(report !== '' ? { report, activity: oneLine(report) } : {}),
  };
}

function newCard(
  it: ThreadItemOf<'collabAgentToolCall'>,
  threadId: string,
  turn: number,
  at: number | undefined,
): SubagentItem {
  const prompt = it.prompt ?? '';
  const card: SubagentItem = {
    kind: 'subagent',
    id: `${it.id}:${threadId}`,
    turn,
    description: oneLine(prompt) || 'Sub-agent',
    prompt:
      prompt.length > PROMPT_CAP
        ? `${prompt.slice(0, PROMPT_CAP - 1)}…`
        : prompt,
    ...(it.model ? { model: it.model } : {}),
    // Codex sub-agents run alongside the parent, which collects them with `wait`.
    background: true,
    status: 'running',
    agentId: threadId,
    ...(at !== undefined ? { startedAt: at } : {}),
    toolUses: 0,
  };
  const st = Object.hasOwn(it.agentsStates, threadId)
    ? it.agentsStates[threadId]
    : undefined;
  if (st !== undefined) return applyAgentState(card, st, at) ?? card;
  return it.status === 'failed' ? settle(card, 'failed', at) : card;
}

/** Update every card matching `pred` wherever it lives (main chat or a sub-agent's chat). */
function updateCards(
  s: CodexState,
  pred: (c: SubagentItem) => boolean,
  fn: (c: SubagentItem) => SubagentItem | null,
): Out {
  const main: ChatItem[] = [];
  for (const it of s.items.values())
    if (it.kind === 'subagent' && pred(it)) {
      const n = fn(it);
      if (n !== null) main.push(n);
    }
  let out: Out = { state: s, events: [] };
  if (main.length) out = putMain(out.state, main);
  for (const [key, store] of s.sub) {
    const changed: SubagentItem[] = [];
    for (const it of store.items.values())
      if (it.kind === 'subagent' && pred(it)) {
        const n = fn(it);
        if (n !== null) changed.push(n);
      }
    if (!changed.length) continue;
    const items = new Map(store.items);
    for (const c of changed) items.set(c.id, c);
    const sub = new Map(out.state.sub);
    sub.set(key, { ...store, items });
    out = {
      state: { ...out.state, sub },
      events: [
        ...out.events,
        { type: 'subItems', toolUseId: key, items: changed },
      ],
    };
  }
  return out;
}

function merge(a: Out, b: Out): Out {
  return { state: b.state, events: [...a.events, ...b.events] };
}

// ---------- writing items ----------

/**
 * The main-chat Map itemsFromTurns owns while it replays history. Writes into
 * it happen in place: copying the Map per item made a 7,000-item replay
 * quadratic (seconds). Set only for the duration of that synchronous call, so
 * every state the live reducer sees stays immutable.
 */
let replayItems: Map<string, ChatItem> | null = null;

function putMain(s: CodexState, changed: ChatItem[]): Out {
  if (!changed.length) return { state: s, events: [] };
  if (s.items === replayItems) {
    for (const it of changed) s.items.set(it.id, it);
    return { state: s, events: [{ type: 'items', items: changed }] };
  }
  const items = new Map(s.items);
  for (const it of changed) items.set(it.id, it);
  return {
    state: { ...s, items },
    events: [{ type: 'items', items: changed }],
  };
}

/** Into a sub-agent's chat: trimmed, capped, and its card's tool count and activity moved. */
function putSub(s: CodexState, cardId: string, changed: ChatItem[]): Out {
  if (!changed.length) return { state: s, events: [] };
  const prev: SubStore = s.sub.get(cardId) ?? { items: new Map(), turn: 0 };
  const t = changed.map(trimItem);
  const items = new Map(prev.items);
  let newTools = 0;
  let activity: string | undefined;
  for (const it of t) {
    const isNew = !prev.items.has(it.id);
    items.set(it.id, it);
    if (it.kind === 'tool') {
      if (isNew) newTools++;
      activity = toolLine(it.name, it.input);
    } else if (it.kind === 'subagent') {
      if (isNew) newTools++;
      activity = oneLine(`Agent: ${it.description}`);
    } else if (it.kind === 'assistant') {
      activity = oneLine(it.text);
    }
  }
  let dropped = prev.dropped ?? 0;
  for (const k of items.keys()) {
    if (items.size <= SUB_ITEMS_MAX) break;
    items.delete(k);
    dropped++;
  }
  const sub = new Map(s.sub);
  sub.set(cardId, { ...prev, items, ...(dropped ? { dropped } : {}) });
  const out: Out = {
    state: { ...s, sub },
    events: [{ type: 'subItems', toolUseId: cardId, items: t }],
  };
  if (newTools === 0 && !activity) return out;
  return merge(
    out,
    updateCards(
      out.state,
      (c) => c.id === cardId,
      (c) => ({
        ...c,
        toolUses: c.toolUses + newTools,
        ...(activity ? { activity } : {}),
      }),
    ),
  );
}

function put(s: CodexState, loc: Loc, changed: ChatItem[]): Out {
  return loc.kind === 'main'
    ? putMain(s, changed)
    : putSub(s, loc.cardId, changed);
}

// ---------- reducers ----------

function onCollab(
  s: CodexState,
  loc: Loc,
  it: ThreadItemOf<'collabAgentToolCall'>,
  turn: number,
  ctx: Ctx,
): Out {
  let out: Out = { state: s, events: [] };
  const at = ctx.now ?? it.completedAtMs ?? it.startedAtMs ?? undefined;
  const fresh: string[] = [];
  if (it.tool === 'spawnAgent') {
    const cards: ChatItem[] = [];
    const subThreads = new Map(s.subThreads);
    const sub = new Map(s.sub);
    for (const tid of it.receiverThreadIds) {
      // A child can report activity for its parent (/root). Registering
      // our own thread here redirects all subsequent replies into that child.
      if (tid === s.threadId || subThreads.has(tid)) continue;
      const card = newCard(
        it,
        tid,
        turn,
        ctx.now ?? it.startedAtMs ?? undefined,
      );
      subThreads.set(tid, card.id);
      sub.set(card.id, { items: new Map(), turn: 0 });
      cards.push(card);
      fresh.push(tid);
    }
    out = put({ ...s, subThreads, sub }, loc, cards);
  }
  // Status reports for agents already on a card (wait, closeAgent, a repeated spawn item, ...).
  for (const [tid, st] of Object.entries(it.agentsStates)) {
    const cardId = out.state.subThreads.get(tid);
    if (cardId === undefined || fresh.includes(tid)) continue;
    out = merge(
      out,
      updateCards(
        out.state,
        (c) => c.id === cardId,
        (c) => applyAgentState(c, st, at),
      ),
    );
  }
  // Replay what the new sub-agents said before their cards existed.
  for (const tid of fresh) {
    const early = out.state.early.get(tid);
    if (!early) continue;
    const rest = new Map(out.state.early);
    rest.delete(tid);
    out = { state: { ...out.state, early: rest }, events: out.events };
    for (const note of early) out = merge(out, reduce(out.state, note, ctx));
  }
  return out;
}

function onItem(
  s: CodexState,
  loc: Loc,
  it: ThreadItem,
  phase: 'started' | 'completed',
  ctx: Ctx,
): Out {
  const turn =
    loc.kind === 'main'
      ? ctx.turn
      : Math.max(1, s.sub.get(loc.cardId)?.turn ?? 1);
  if (it.type === 'collabAgentToolCall') return onCollab(s, loc, it, turn, ctx);
  if (it.type === 'subAgentActivity') {
    const tid = it.agentThreadId;
    const status =
      it.kind === 'interrupted'
        ? 'interrupted'
        : it.kind === 'completed'
          ? 'completed'
          : 'running';
    return onCollab(
      s,
      loc,
      {
        type: 'collabAgentToolCall',
        id: it.id,
        tool: 'spawnAgent',
        receiverThreadIds: [tid],
        prompt: it.agentPath,
        model: it.model,
        startedAtMs: it.startedAtMs,
        completedAtMs: it.completedAtMs,
        agentsStates: { [tid]: { status } },
      },
      turn,
      ctx,
    );
  }
  const row = mapItem(it, turn, ctx.cwd, phase);
  let out = put(s, loc, row ? [row] : []);
  // A finished message replaces the stream.
  if (
    loc.kind === 'main' &&
    it.type === 'agentMessage' &&
    phase === 'completed' &&
    row !== null &&
    it.id === s.streamingItemId &&
    out.state.streaming !== ''
  ) {
    const { streamingItemId: _i, ...rest } = out.state;
    void _i;
    out = {
      state: { ...rest, streaming: '' },
      events: [...out.events, { type: 'streaming', text: '' }],
    };
  }
  return out;
}

/** Tools of the main chat still running: stopped (the turn ended without them). */
function settleRunningTools(s: CodexState): Out {
  const changed: ChatItem[] = [];
  for (const it of s.items.values())
    if (it.kind === 'tool' && it.status === 'running')
      changed.push({ ...it, status: 'error', stopped: true });
  return putMain(s, changed);
}

function onTurnCompleted(s: CodexState, turn: Turn, ctx?: Ctx): Out {
  let out: Out = settleRunningTools(s);
  // On cancellation Codex can abort the entire agent tree without writing
  // individual interrupted activities to the parent thread. This boundary is
  // present both live and in thread/turns/list. Normal turn ends leave
  // background work alone.
  if (turn.status === 'interrupted') {
    const at =
      ctx?.now ??
      (turn.completedAt == null ? undefined : turn.completedAt * 1000);
    out = merge(
      out,
      updateCards(
        out.state,
        (c) => c.status === 'running',
        (c) => settle(c, 'stopped', at),
      ),
    );
  }
  // Live item/completed can be absent. Replay already consumed all turn items.
  if (ctx && turn.status === 'completed') {
    const rows: ChatItem[] = [];
    for (const item of turn.items) {
      if (item.type !== 'agentMessage' && item.type !== 'userMessage') continue;
      const row = mapItem(item, ctx.turn, ctx.cwd, 'completed');
      if (row?.kind !== 'assistant' && row?.kind !== 'user') continue;
      const previous = s.items.get(row.id);
      if (previous?.kind !== row.kind || previous.text !== row.text)
        rows.push(row);
    }
    const id = s.streamingItemId;
    if (
      id &&
      s.streaming.trim() &&
      !rows.some((r) => r.id === id) &&
      !turn.items.some(
        (i) => i.type === 'agentMessage' && i.id === id && i.text.trim(),
      )
    )
      rows.push({ kind: 'assistant', id, turn: ctx.turn, text: s.streaming });
    out = merge(out, putMain(out.state, rows));
  }
  if (turn.status === 'failed') {
    const msg = turn.error?.message.trim() ?? '';
    const text = msg !== '' ? msg : 'The turn failed.';
    out.events.push({ type: 'warning', text });
  }
  if (out.state.streaming !== '') {
    const { streamingItemId: _i, ...rest } = out.state;
    void _i;
    out = {
      state: { ...rest, streaming: '' },
      events: [...out.events, { type: 'streaming', text: '' }],
    };
  }
  return out;
}

function windowUsage(w: RateLimitWindow, slot: 'fiveHour' | 'week'): UsageInfo {
  const pct = Math.round(w.usedPercent * 100) / 100;
  const resets = w.resetsAt ?? undefined;
  return slot === 'fiveHour'
    ? {
        fiveHourPct: pct,
        ...(resets !== undefined ? { fiveHourResetsAt: resets } : {}),
      }
    : {
        weekPct: pct,
        ...(resets !== undefined ? { weekResetsAt: resets } : {}),
      };
}

function rateLimitUsage(
  primary: RateLimitWindow | null | undefined,
  secondary: RateLimitWindow | null | undefined,
): UsageInfo {
  const slotOf = (
    w: RateLimitWindow,
    fallback: 'fiveHour' | 'week',
  ): 'fiveHour' | 'week' =>
    w.windowDurationMins === 300
      ? 'fiveHour'
      : w.windowDurationMins === 10080
        ? 'week'
        : fallback;
  let usage: UsageInfo = {};
  if (primary)
    usage = { ...usage, ...windowUsage(primary, slotOf(primary, 'fiveHour')) };
  if (secondary)
    usage = { ...usage, ...windowUsage(secondary, slotOf(secondary, 'week')) };
  return usage;
}

function threadOf(note: CodexNotification): string | undefined {
  switch (note.method) {
    case 'account/rateLimits/updated':
      return undefined;
    default:
      return note.params.threadId ?? undefined;
  }
}

/** Where a thread's notifications go: main, a card's chat, or held until its card exists. */
function route(s: CodexState, threadId: string | undefined): Loc | 'early' {
  if (threadId === undefined || threadId === s.threadId) return MAIN;
  const cardId = s.subThreads.get(threadId);
  if (cardId !== undefined) return { kind: 'sub', cardId };
  if (s.threadId === undefined) return MAIN;
  return 'early';
}

function hold(s: CodexState, threadId: string, note: CodexNotification): Out {
  const early = new Map(s.early);
  const list = [...(early.get(threadId) ?? []), note].slice(-EARLY_PER_THREAD);
  early.delete(threadId);
  early.set(threadId, list);
  while (early.size > EARLY_THREADS) {
    const oldest = early.keys().next().value;
    if (oldest === undefined) break;
    early.delete(oldest);
  }
  return { state: { ...s, early }, events: [] };
}

function onSubNote(
  s: CodexState,
  cardId: string,
  note: CodexNotification,
  ctx: Ctx,
): Out {
  const loc: Loc = { kind: 'sub', cardId };
  switch (note.method) {
    case 'item/started':
    case 'item/completed':
      return onItem(
        s,
        loc,
        note.params.item,
        note.method === 'item/started' ? 'started' : 'completed',
        ctx,
      );
    case 'turn/started': {
      const store = s.sub.get(cardId);
      if (!store) return { state: s, events: [] };
      const sub = new Map(s.sub);
      sub.set(cardId, { ...store, turn: store.turn + 1 });
      return updateCards(
        { ...s, sub },
        (c) => c.id === cardId && c.status !== 'running',
        (c) => settle(c, 'running', ctx.now),
      );
    }
    case 'turn/completed': {
      const status = note.params.turn.status;
      if (
        status !== 'completed' &&
        status !== 'failed' &&
        status !== 'interrupted'
      )
        return { state: s, events: [] };
      return updateCards(
        s,
        (c) => c.id === cardId && c.status === 'running',
        (c) =>
          settle(
            c,
            status === 'completed'
              ? 'done'
              : status === 'failed'
                ? 'failed'
                : 'stopped',
            ctx.now,
          ),
      );
    }
    default:
      // Deltas, usage and warnings of a sub-agent stay out of the main chat.
      return { state: s, events: [] };
  }
}

function reduce(s: CodexState, note: CodexNotification, ctx: Ctx): Out {
  const none: Out = { state: s, events: [] };
  if (note.method === 'account/rateLimits/updated') {
    const r = note.params.rateLimits;
    const usage = rateLimitUsage(r.primary, r.secondary);
    return Object.keys(usage).length
      ? { state: s, events: [{ type: 'usage', usage }] }
      : none;
  }
  const tid = threadOf(note);
  const loc = route(s, tid);
  if (loc === 'early') return tid !== undefined ? hold(s, tid, note) : none;
  if (loc.kind === 'sub') return onSubNote(s, loc.cardId, note, ctx);

  switch (note.method) {
    case 'item/started':
      return onItem(s, MAIN, note.params.item, 'started', ctx);
    case 'item/completed':
      return onItem(s, MAIN, note.params.item, 'completed', ctx);
    case 'turn/plan/updated': {
      const { turnId, explanation, plan } = note.params;
      const text = [
        '**Plan**',
        explanation,
        ...plan.map(
          (p) =>
            '- ' +
            (p.status === 'completed'
              ? '✓'
              : p.status === 'inProgress'
                ? '◉'
                : '○') +
            ' ' +
            p.step,
        ),
      ]
        .filter(Boolean)
        .join('\n');
      return putMain(s, [
        { kind: 'assistant', id: 'plan:' + turnId, turn: ctx.turn, text },
      ]);
    }
    case 'item/plan/delta': {
      const { itemId, delta } = note.params,
        prev = s.items.get(itemId);
      return putMain(s, [
        {
          kind: 'assistant',
          id: itemId,
          turn: ctx.turn,
          text: (prev?.kind === 'assistant' ? prev.text : '') + delta,
        },
      ]);
    }
    case 'item/fileChange/patchUpdated':
      return onItem(
        s,
        MAIN,
        {
          type: 'fileChange',
          id: note.params.itemId,
          changes: note.params.changes,
        },
        'started',
        ctx,
      );
    case 'item/mcpToolCall/progress':
    case 'item/commandExecution/outputDelta':
    case 'item/fileChange/outputDelta': {
      const item = s.items.get(note.params.itemId);
      if (item?.kind !== 'tool' || item.status !== 'running') return none;
      const text =
        'message' in note.params
          ? note.params.message
          : (item.resultText ?? '') + note.params.delta;
      return putMain(s, [
        { ...item, resultText: scrub(text).slice(-RESULT_TEXT_CAP) },
      ]);
    }
    case 'model/rerouted':
      return {
        state: s,
        events: [
          {
            type: 'warning',
            text:
              'Model changed from ' +
              note.params.fromModel +
              ' to ' +
              note.params.toModel +
              '.',
          },
        ],
      };
    case 'configWarning':
      return {
        state: s,
        events: [
          {
            type: 'warning',
            text: scrub(
              [note.params.summary, note.params.details, note.params.path]
                .filter(Boolean)
                .join(' · '),
            ),
          },
        ],
      };
    case 'item/agentMessage/delta': {
      const { itemId, delta } = note.params;
      const streaming =
        s.streamingItemId === itemId ? s.streaming + delta : delta;
      return {
        state: { ...s, streaming, streamingItemId: itemId },
        events: [{ type: 'streaming', text: streaming }],
      };
    }
    case 'turn/completed':
      return onTurnCompleted(s, note.params.turn, ctx);
    case 'thread/tokenUsage/updated': {
      // `total` is the thread's running sum over every request (it passes the
      // window on a long thread); `last` is the latest request, whose tokens
      // are what currently sits in the context window. Codex's own TUI computes
      // "context left" from `last`, so do we; `total` only when `last` is absent.
      const { last, total, modelContextWindow } = note.params.tokenUsage;
      if (!modelContextWindow || modelContextWindow <= 0) return none;
      const used = (last ?? total).totalTokens;
      const contextPct = Math.min(
        100,
        Math.round((100 * used) / modelContextWindow),
      );
      return {
        state: s,
        events: [
          {
            type: 'usage',
            usage: {
              contextPct,
              contextTokens: used,
              contextWindow: modelContextWindow,
            },
          },
        ],
      };
    }
    case 'error':
      return note.params.willRetry
        ? {
            state: s,
            events: [
              {
                type: 'warning',
                text: CODEX_RETRY_PREFIX + scrub(note.params.error.message),
              },
            ],
          }
        : none;
    case 'warning':
      return note.params.message.trim()
        ? {
            state: s,
            events: [{ type: 'warning', text: scrub(note.params.message) }],
          }
        : none;
    default:
      // Turn numbering and approval resolution belong to the proxy.
      return none;
  }
}

/** Fold one notification into the state. Never throws; unknown input is ignored. */
export function reduceCodexNotification(
  state: CodexState,
  notification: CodexNotification,
  ctx: CodexContext,
): Out {
  return reduce(state, notification, ctx);
}

// ---------- turn rows and history ----------

/** Files the turn's tools changed (fileChange items), for a row with no snapshot paths. */
export function turnPaths(state: CodexState, turn: number): string[] {
  const out = new Set<string>();
  for (const it of state.items.values())
    if (it.turn === turn && it.kind === 'tool')
      for (const p of it.paths) out.add(p);
  return [...out];
}

/**
 * The row that ends a turn. The proxy adds it on turn/completed (it knows the
 * snapshot paths and whether the turn is undoable), with `turnPaths` when it
 * has no snapshots.
 */
export function turnEndItem(turn: number, paths: string[]): ChatItem {
  return { kind: 'turnEnd', id: `turnEnd-${turn}`, turn, paths };
}

/**
 * Rebuild the chat from a thread's turns in order: turns[i] is our turn
 * `firstTurn + i` (1 when `turns` is the whole thread; later when it is only
 * the most recent turns), a turnEnd row after every finished turn (paths from
 * its file changes; `undoable` is left to the proxy). `state` continues live
 * from there, so later wait or closeAgent items still find their cards.
 */
export function itemsFromTurns(
  turns: Turn[],
  cwd: string,
  threadId?: string,
  firstTurn = 1,
): { items: ChatItem[]; turnIds: string[]; state: CodexState } {
  let s = initialCodexState(threadId !== undefined ? { threadId } : {});
  const turnIds: string[] = [];
  // Linear replay: main-chat writes go straight into this one Map (see putMain).
  const prevReplay = replayItems;
  replayItems = s.items;
  try {
    turns.forEach((t, i) => {
      const turn = firstTurn + i;
      turnIds.push(t.id);
      const ctx: Ctx = { turn, now: undefined, cwd };
      const paths = new Set<string>();
      for (const it of t.items) {
        s = onItem(s, MAIN, it, 'completed', ctx).state;
        // turnPaths over the whole chat per turn would be quadratic too.
        const row = it.id !== undefined ? s.items.get(it.id) : undefined;
        if (row?.kind === 'tool' && row.turn === turn)
          for (const p of row.paths) paths.add(p);
      }
      if (t.status === 'inProgress') return;
      s = onTurnCompleted(s, t).state;
      s = putMain(s, [turnEndItem(turn, [...paths])]).state;
    });
  } finally {
    replayItems = prevReplay;
  }
  return { items: [...s.items.values()], turnIds, state: s };
}
