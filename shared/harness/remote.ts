import { UsageLimitsSchema } from './usageLimits';
// Phone access relay protocol. A phone calls a method on a computer (or on one of
// its sessions); the server checks the computer is the caller's and pushes the
// frame to that same user's sockets; the computer link answers with a reply, and
// streams session events while a phone holds a lease. Every frame is validated
// with these schemas on the server, on the desktop and on the phone.
import { z } from 'zod';
import {
  AiCommentSchema,
  AiEditRequestSchema,
  AiInsertRequestSchema,
  AiRemoveRequestSchema,
} from './aiCommentSchemas';
import { ForkRecordSchema } from './forks';
import {
  AgentRowsSchema,
  ApprovalDecisionSchema,
  DiffScopeSchema,
  ProxyEventSchema,
  ProxySnapshotSchema,
  ProxyStateSchema,
} from './schemas';
import type { ChatItem, PendingApproval, ProxySnapshot } from './types';

export const RELAY_TAG = 'ugly-code/1';
// Legacy links strip unknown fields (including targetRun). A separate tag
// keeps them from processing calls intended for a specific upgraded link.
export const DIRECT_TAG = 'ugly-code/direct/1';

/** Calls on the computer itself (no session). */
export const COMPUTER_METHODS = [
  'list',
  'start',
  'pickerStart',
  'listDir',
  'findRepos',
  'gitWorkspace',
  'gitSearch',
  'githubAuth',
  'gitFile',
  'newSession',
  'setFavorite',
  'markSessionsSeen',
  'renameSession',
] as const;
/** Calls on one session: its proxy, or its folder (Changes and Code, resolved on the
 *  desktop from the session's own cwd). The phone can do nothing else. */
export const SESSION_METHODS = [
  'attach',
  'historyChunk',
  'approvalChunk',
  'agentHistory',
  'stopSubagent',
  'editQueue',
  'steerQueued',
  'outputChunk',
  'send',
  'answer',
  'interrupt',
  'ping',
  'turns',
  'diff',
  'commits',
  'repos',
  'sessionWork',
  'sessionHistory',
  'previewFile',
  'previewSite',
  'resolveChatFile',
  'codeReview',
  'commit',
  'tree',
  'readFile',
  'chatPreview',
  'generatedImage',
  'uploadChunk',
  'attachDesktopFile',
  'settingsRead',
  'undoTurn',
  'undoPreview',
  'recoveries',
  'restoreRecovery',
  'aiComments.list',
  'aiComments.insert',
  'aiComments.edit',
  'aiComments.remove',
  'aiComments.message',
  'forkList',
  'forkCreate',
  'forkCompare',
  'forkDiff',
  'forkKeep',
  'forkSeen',
] as const;
export type ComputerMethod = (typeof COMPUTER_METHODS)[number];
export type SessionMethod = (typeof SESSION_METHODS)[number];

/** A call is small (a prompt, an answer); replies and events can carry a snapshot.
 *  Both stay under the Node dev server's 100 KB JSON body limit. */
export const MAX_CALL_BYTES = 48 * 1024;
export const MAX_FRAME_BYTES = 90 * 1024;

export const ComputerIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{2,63}$/);
export const SessionIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
/** callId / viewerId: random UUIDs minted by the phone. */
export const RelayIdSchema = z.string().regex(/^[A-Za-z0-9-]{8,64}$/);
export const ComputerNameSchema = z.string().trim().min(1).max(60);

/** One run of the computer link: sequence numbers restart with a new run. */
export const RunIdSchema = z.string().regex(/^[A-Za-z0-9-]{4,64}$/);

export const RemoteCallInputSchema = z.object({
  // The index task build targeted by this UI, independent of the page release.
  uiBuildId: z.string().max(64).optional(),
  computerId: ComputerIdSchema,
  callId: RelayIdSchema,
  targetRun: RunIdSchema.optional(),
  direct: z.boolean().optional(),
  viewerId: RelayIdSchema,
  sessionId: SessionIdSchema.optional(),
  method: z.enum([...COMPUTER_METHODS, ...SESSION_METHODS]),
  payload: z.unknown().optional(),
});
export type RemoteCallInput = z.infer<typeof RemoteCallInputSchema>;

export const RemoteReplyInputSchema = z.object({
  computerId: ComputerIdSchema,
  callId: RelayIdSchema,
  viewerId: RelayIdSchema,
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.string().max(2000).optional(),
});
export type RemoteReplyInput = z.infer<typeof RemoteReplyInputSchema>;

export const RemoteEventInputSchema = z.object({
  computerId: ComputerIdSchema,
  sessionId: SessionIdSchema,
  run: RunIdSchema,
  seq: z.number().int().nonnegative(),
  event: ProxyEventSchema,
});
export type RemoteEventInput = z.infer<typeof RemoteEventInputSchema>;

export const RelayFrameSchema = z.discriminatedUnion('kind', [
  RemoteCallInputSchema.extend({
    r: z.enum([RELAY_TAG, DIRECT_TAG]),
    kind: z.literal('call'),
  }),
  RemoteReplyInputSchema.extend({
    r: z.literal(RELAY_TAG),
    kind: z.literal('reply'),
  }),
  RemoteEventInputSchema.extend({
    r: z.literal(RELAY_TAG),
    kind: z.literal('event'),
  }),
]);
export type RelayFrame = z.infer<typeof RelayFrameSchema>;

// ---- method payloads and results ----

export const SendPayloadSchema = z.object({
  text: z.string().min(1).max(40_000),
});
export const AnswerPayloadSchema = z.object({
  reviewToken: z.uuid().optional(),
  approvalId: z.string().min(1).max(200),
  decision: ApprovalDecisionSchema,
});
export const PingPayloadSchema = z.object({ visible: z.boolean() });
/** `include`: list this session even when it is not among the newest (a link to it). */
export const ListPayloadSchema = z
  .object({ include: SessionIdSchema.optional() })
  .optional();
export const StartPayloadSchema = z.object({
  sessionId: SessionIdSchema,
  waitForUpgrade: z.boolean().optional(),
  upgrade: z.object({ token: z.uuid(), force: z.boolean() }).optional(),
});
export const StartReplySchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object({
    ok: z.literal(false),
    token: z.uuid(),
    run: RunIdSchema,
    canForce: z.boolean(),
    stopping: z.boolean(),
    unsupported: z.boolean(),
  }),
]);

/** Diff and file text sent to a phone is cut to this many characters (marked truncated). */
export const PHONE_TEXT_MAX = 60_000;

const PathSchema = z.string().min(1).max(4096);
export const ListDirPayloadSchema = z.object({ path: PathSchema });
export const FindReposPayloadSchema = z
  .object({ refresh: z.boolean().optional() })
  .optional();
/** `harness` absent (a phone before Codex): Claude. */
export const NewSessionPayloadSchema = z.object({
  cwd: PathSchema,
  harness: z.enum(['claude', 'codex']).optional(),
});
export const DiffPayloadSchema = z.object({
  root: PathSchema,
  scope: DiffScopeSchema,
});
export const CommitsPayloadSchema = z.object({ root: PathSchema });
export const ReposPayloadSchema = z.object({
  paths: z.array(PathSchema).max(5000),
});
export const CommitPayloadSchema = z.object({
  root: PathSchema,
  paths: z.array(PathSchema).min(1).max(2000),
  message: z.string().min(1).max(5000),
});
export const TreePayloadSchema = z.object({ dir: PathSchema });
export const ReadFilePayloadSchema = z.object({ path: PathSchema });
export const UndoPayloadSchema = z.object({
  turn: z.number().int().nonnegative(),
});
export const RestoreRecoveryPayloadSchema = z.object({
  ref: z.string().min(1).max(200),
});

/**
 * @ai comments from a phone. The session is the call's target and its folder comes
 * from this computer's own records, so none of these carry a `cwd` (a phone-sent one
 * is dropped by the parse).
 */
export const AiListPayloadSchema = z.object({
  scanId: z.string().min(1).max(100).optional(),
  cursor: z.number().int().min(0).optional(),
});
export const AiListResultSchema = z.object({
  scanId: z.string(),
  /** `clipped`: body or raw lines were cut to fit a frame, so edit and remove are not offered. */
  comments: z.array(
    AiCommentSchema.extend({ clipped: z.boolean().optional() }),
  ),
  /** Index of the next page's first comment, null on the last page. */
  next: z.number().int().nullable(),
  truncated: z.boolean(),
  timedOut: z.boolean(),
  /** The scan's errors (at most 10, each cut at 500 characters); older hosts omit it. */
  errors: z.array(z.string()).optional(),
});
export type AiListResult = z.infer<typeof AiListResultSchema>;
export const AiPhoneInsertSchema = AiInsertRequestSchema.omit({
  cwd: true,
}).extend({
  path: PathSchema,
});
export const AiPhoneEditSchema = AiEditRequestSchema.omit({ cwd: true }).extend(
  {
    path: PathSchema,
  },
);
export const AiPhoneRemoveSchema = AiRemoveRequestSchema.omit({
  cwd: true,
}).extend({
  path: PathSchema,
});
export const AiMessagePayloadSchema = z.object({
  keys: z
    .array(z.object({ absPath: PathSchema, line: z.number().int().min(1) }))
    .max(500),
});
export const AiMessageResultSchema = z.object({ text: z.string() });

/**
 * Forks from a phone. The call's own session is the fork's source, side A (compare
 * and diff) or the side to keep; `other` is the second session. Folders and busy
 * sessions are worked out by this computer, so none of these carry a `cwd` or a
 * `live` list (phone-sent ones are dropped by the parse).
 */
export const FORK_TITLE_MAX = 200;
export const ForkPhoneCreateSchema = z.object({
  turn: z.number().int().nonnegative(),
  title: z.string().trim().min(1).max(FORK_TITLE_MAX),
});
export const ForkPhonePairSchema = z.object({ other: SessionIdSchema });
/** The session's fork family, the live ones' states and when each was last looked at.
 *  Every time is on the computer's clock; `now` is its reading of it. */
export const ForkFamilyResultSchema = z.object({
  records: z.array(ForkRecordSchema),
  /** How many older forks were left out to fit the reply. */
  omitted: z.number().optional(),
  live: z.array(
    z.object({
      sessionId: z.string(),
      state: ProxyStateSchema,
      pending: z.number(),
      agents: z.number().optional(),
      lastTurnEndedAt: z.number().optional(),
    }),
  ),
  seen: z.object({
    since: z.number(),
    seen: z.record(z.string(), z.number()),
  }),
  now: z.number(),
});
export type ForkFamilyResult = z.infer<typeof ForkFamilyResultSchema>;

/** Replies of the phone's Code, commit and new-session calls (the other replies reuse
 *  the desktop's own schemas). */
export const TreeEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  isDir: z.boolean(),
});
export const CodeFileResultSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('text'),
    text: z.string(),
    mtime: z.number(),
    editable: z.boolean(),
    truncated: z.literal(true).optional(),
  }),
  z.object({
    kind: z.literal('blocked'),
    reason: z.enum(['binary', 'large', 'unreadable', 'outside']),
  }),
]);
export const CommitResultSchema = z.object({
  ok: z.boolean(),
  out: z.string(),
});
/** A new Codex session's id is its thread id; `harness` is absent from older computers (Claude). */
export const NewSessionResultSchema = z.object({
  sessionId: SessionIdSchema,
  harness: z.enum(['claude', 'codex']).optional(),
});

/** What a view tells the proxy about itself. */
export const ViewerPingSchema = z.object({
  viewerId: z.string().min(1).max(80),
  visible: z.boolean(),
  remote: z.boolean().optional(),
});
export type ViewerPing = z.infer<typeof ViewerPingSchema>;

export const RemoteSessionRowSchema = z.object({
  agentRows: AgentRowsSchema.optional(),
  limits: UsageLimitsSchema.optional(),
  /** Unread completion on the computer's clock, omitted for older hosts. */
  unreadAt: z.number().optional(),
  updatePreview: z.string().max(140).optional(),
  agents: z.number().optional(),
  agentNames: z.array(z.string()).optional(),
  sessionId: SessionIdSchema,
  title: z.string(),
  repo: z.string(),
  turnStartedAt: z.number().optional(),
  turnDurationMs: z.number().optional(),
  lastActive: z.number(),
  status: z.enum(['needs_you', 'working', 'idle', 'not_running']),
  pending: z.number().int().nonnegative(),
  /** The agent running it; absent from a computer before Codex sessions (Claude). */
  harness: z.enum(['claude', 'codex']).optional(),
  /** Set on a fork; `done`: it finished a turn nobody has looked at yet. */
  fork: z
    .object({
      sourceSessionId: SessionIdSchema,
      rootSessionId: SessionIdSchema.optional(),
      sourceTitle: z.string().optional(),
      status: z.enum(['active', 'kept', 'discarded']),
      done: z.boolean().optional(),
    })
    .optional(),
  /** Starred on that computer; absent from one whose favorites a phone cannot reach yet. */
  favorite: z.boolean().optional(),
});
export type RemoteSessionRow = z.infer<typeof RemoteSessionRowSchema>;

export const RemoteListResultSchema = z.object({
  computer: z.object({
    id: ComputerIdSchema,
    name: z.string(),
    history: z.boolean().optional(),
  }),
  sessions: z.array(RemoteSessionRowSchema),
});
export type RemoteListResult = z.infer<typeof RemoteListResultSchema>;

export const HistoryPageSchema = z.object({
  snap: ProxySnapshotSchema,
  before: z.number().int().nonnegative(),
});
export type HistoryPage = z.infer<typeof HistoryPageSchema>;

export const RemoteSnapshotSchema = z.object({
  direct: z.boolean().optional(),
  supportsTargetRun: z.boolean().optional(),
  snap: ProxySnapshotSchema,
  seq: z.number().int().nonnegative(),
  run: RunIdSchema,
  trimmed: z.boolean(),
});
export type RemoteSnapshot = z.infer<typeof RemoteSnapshotSchema>;

export const RemoteComputerSchema = z.object({
  computerId: ComputerIdSchema,
  name: z.string(),
  lastSeen: z.number(),
  status: z.enum(['online', 'offline']),
  reason: z
    .enum([
      'asleep',
      'signed_out',
      'claude_signin',
      'restarting',
      'quit',
      'off',
    ])
    .optional(),
  /** The computer's time zone, for "since 03:12" on the phone. */
  tz: z.string().optional(),
});
export type RemoteComputer = z.infer<typeof RemoteComputerSchema>;

// ---- health and heartbeat ----
// Status only: each check is a state, never the value it read (no user name, no
// Claude account email or org).

export const CheckStateSchema = z.enum(['ok', 'off', 'unknown', 'unsupported']);
export const MachineChecksSchema = z.object({
  loginItem: CheckStateSchema,
  background: CheckStateSchema,
  noSleep: CheckStateSchema,
  autoRestart: CheckStateSchema,
  wakeOnNetwork: CheckStateSchema,
  autoLogin: CheckStateSchema,
  fileVault: z.enum(['on', 'off', 'unknown', 'unsupported']),
});
export const ClaudeSignInSchema = z.enum([
  'signed_in',
  'signed_out',
  'missing',
  'unknown',
]);
export const ComputerHealthSchema = z.object({
  checks: MachineChecksSchema,
  claude: ClaudeSignInSchema,
  tz: z.string().max(64),
  studio: z.string().max(40).optional(),
});
/**
 * Why the computer link is leaving: ugly-app's HostGoingAwayReason values, plus
 * ugly-code's own `off` (the user switched Phone access off on the desktop).
 */
export const AwayReasonSchema = z.enum([
  'quit',
  'update',
  'shutdown',
  'sleep',
  'signed-out',
  'off',
]);
/** The desktop re-registers (bumping lastSeen) this often while connected. */
export const REGISTER_EVERY_MS = 30 * 60_000;
export const RemoteHeartbeatInputSchema = z.object({
  computerId: ComputerIdSchema,
  health: ComputerHealthSchema,
  away: AwayReasonSchema.optional(),
});
export type CheckState = z.infer<typeof CheckStateSchema>;
export type MachineChecks = z.infer<typeof MachineChecksSchema>;
export type ClaudeSignIn = z.infer<typeof ClaudeSignInSchema>;
export type ComputerHealth = z.infer<typeof ComputerHealthSchema>;
export type AwayReason = z.infer<typeof AwayReasonSchema>;
export type RemoteHeartbeatInput = z.infer<typeof RemoteHeartbeatInputSchema>;

// ---- helpers ----

/** Readable, stable computer id: hostname slug plus 8 random base32 characters. */
export function makeComputerId(hostname: string, random: () => string): string {
  const slug = hostname
    .toLowerCase()
    .replace(/\.local$/, '')
    .replace(/['\u2019]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  const suffix = random()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 8)
    .padEnd(8, '0');
  return slug === '' ? `computer-${suffix}` : `${slug}-${suffix}`;
}

/** A readable default computer name from the hostname. */
export function defaultComputerName(hostname: string): string {
  const n = hostname
    .replace(/\.local$/, '')
    .replace(/-/g, ' ')
    .trim();
  return n === '' ? 'My computer' : n.slice(0, 60);
}

function cut(s: string | undefined, max: number): string | undefined {
  if (s === undefined || s.length <= max) return s;
  return `${s.slice(0, max)}...`;
}

/** Keys whose value says what a tool acts on; kept longer than other strings. */
const KEY_FIELDS = new Set([
  'file_path',
  'path',
  'notebook_path',
  'command',
  'url',
  'pattern',
]);

function trimAny(
  v: unknown,
  maxText: number,
  depth: number,
  key?: string,
): unknown {
  if (typeof v === 'string') {
    const max =
      key !== undefined && KEY_FIELDS.has(key)
        ? Math.max(maxText, 4000)
        : maxText;
    return v.length <= max
      ? v
      : `${v.slice(0, max)}... (${v.length - max} more characters)`;
  }
  if (v === null || typeof v !== 'object') return v;
  if (depth >= 6) return '...';
  if (Array.isArray(v)) {
    const out = v.slice(0, 50).map((x) => trimAny(x, maxText, depth + 1));
    if (v.length > 50) out.push(`... (${v.length - 50} more)`);
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v))
    out[k] = trimAny(x, maxText, depth + 1, k);
  return out;
}

/**
 * A tool input as the phone sees it: long strings cut to a preview (the path and
 * command kept). The desktop never takes the phone's copy back: an answer only
 * names the approval, and the proxy resolves it with its own full input.
 */
export function trimInput(
  input: Record<string, unknown>,
  maxText = 2000,
): Record<string, unknown> {
  const t = trimAny(input, maxText, 0);
  return typeof t === 'object' && t !== null && !Array.isArray(t)
    ? (t as Record<string, unknown>)
    : {};
}

function inputIsLong(input: Record<string, unknown>, maxText: number): boolean {
  return jsonBytes(input) > maxText;
}

/** One chat item for the phone: long tool output and input cut. */
export function trimItem(
  it: ChatItem,
  maxText = 2000,
  maxProse = 20_000,
): { item: ChatItem; trimmed: boolean } {
  if (it.kind === 'tool') {
    const longResult =
      it.resultText !== undefined && it.resultText.length > maxText;
    const longInput = inputIsLong(it.input, maxText);
    const bulky =
      jsonBytes(it.blocks ?? []) > maxText * 2 ||
      jsonBytes(it.links ?? []) > maxText * 2 ||
      jsonBytes(it.paths) > maxText * 2;
    if (!longResult && !longInput && !bulky)
      return { item: it, trimmed: false };
    return {
      item: {
        ...it,
        clipped: true,
        ...(bulky ? { blocks: [], links: [], paths: [] } : {}),
        ...(longResult
          ? { resultText: cut(it.resultText, maxText) ?? '' }
          : {}),
        ...(longInput ? { input: trimInput(it.input, maxText) } : {}),
      },
      trimmed: true,
    };
  }
  if (
    (it.kind === 'assistant' || it.kind === 'user') &&
    it.text.length > maxProse
  ) {
    return {
      item: { ...it, clipped: true, text: cut(it.text, maxProse) ?? '' },
      trimmed: true,
    };
  }
  if (
    it.kind === 'subagent' &&
    (it.prompt.length > maxProse || (it.report?.length ?? 0) > maxProse)
  ) {
    return {
      item: {
        ...it,
        clipped: true,
        prompt: cut(it.prompt, maxProse) ?? '',
        ...(it.report !== undefined
          ? { report: cut(it.report, maxProse) ?? '' }
          : {}),
      },
      trimmed: true,
    };
  }
  return { item: it, trimmed: false };
}

/** Pending approvals for the phone: their inputs cut like tool inputs. */
export function trimPending(
  p: PendingApproval[],
  maxText = 2000,
): { pending: PendingApproval[]; trimmed: boolean } {
  let trimmed = false;
  const pending = p.map((a) => {
    if (jsonBytes(a) <= maxText) return a;
    trimmed = true;
    // A wide input with many short fields can still exceed the entire frame.
    // The phone fetches the full request separately before showing controls.
    const preview = trimInput(a.input, maxText);
    return {
      id: a.id,
      toolName: a.toolName,
      askedAt: a.askedAt,
      canAlwaysAllow: false,
      incomplete: true,
      input: jsonBytes(preview) <= maxText + 512 ? preview : {},
    };
  });
  return { pending, trimmed };
}

/** Keep a snapshot small enough for a phone: the newest items, long tool output and inputs cut. */
export function trimSnapshot(
  s: ProxySnapshot,
  maxItems = 150,
  maxText = 2000,
  maxProse = 20000,
): { snap: ProxySnapshot; trimmed: boolean } {
  let trimmed = s.items.length > maxItems;
  const items: ChatItem[] = s.items.slice(-maxItems).map((it) => {
    const r = trimItem(it, maxText, maxProse);
    if (r.trimmed) trimmed = true;
    return r.item;
  });
  const p = trimPending(s.pending, maxText);
  const nestedAgents = [
    ...(s.nestedAgents ?? []),
    ...s.items
      .slice(0, -maxItems)
      .filter((it) => it.kind === 'subagent' && it.status === 'running'),
  ].flatMap((it) =>
    it.kind === 'subagent'
      ? [
          {
            ...it,
            prompt: '',
            report: '',
            activity: it.activity?.slice(0, 200) ?? '',
          },
        ]
      : [],
  );
  if (p.trimmed) trimmed = true;
  const streamingText =
    s.streamingText.length > 20_000
      ? s.streamingText.slice(-20_000)
      : s.streamingText;
  if (streamingText !== s.streamingText) trimmed = true;
  if (!trimmed) return { snap: s, trimmed: false };
  return {
    snap: {
      ...s,
      ...(nestedAgents.length ? { nestedAgents } : {}),
      ...(items.length < s.items.length ? { earlier: true } : {}),
      items,
      pending: p.pending,
      streamingText,
    },
    trimmed: true,
  };
}

/** Bytes of a value as JSON (UTF-8). */
export function jsonBytes(v: unknown): number {
  return new TextEncoder().encode(JSON.stringify(v === undefined ? null : v))
    .length;
}

/** The production relay: where every production build's computer link connects. */
export const PROD_ORIGIN = 'https://code.ugly.bot';

/**
 * Which server a computer link may connect to: production, or a local dev server
 * (a dev build of the page passes its own origin). Anything else is refused, so a
 * page served from somewhere else cannot point this computer's link at itself.
 */
export function relayOriginAllowed(origin: string): boolean {
  if (origin === PROD_ORIGIN) return true;
  try {
    const u = new URL(origin);
    return (
      u.protocol === 'http:' &&
      (u.hostname === 'localhost' || u.hostname === '127.0.0.1') &&
      u.pathname === '/' &&
      origin === u.origin
    );
  } catch {
    return false;
  }
}
