// Runtime (zod) mirrors of shared/harness/types.ts. The page client and the proxy
// task both validate payloads with these. The type-level checks at the bottom fail
// the typecheck if a schema and its interface drift apart.
import { z } from 'zod';
import type {
  ApprovalDecision,
  ChatItem,
  PendingApproval,
  ProxyEvent,
  ProxySnapshot,
  ProxyState,
  SessionRow,
  UsageInfo,
} from './types';

const input = z.record(z.string(), z.unknown());

export const ChatItemSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user'), id: z.string(), turn: z.number(), text: z.string() }),
  z.object({ kind: z.literal('assistant'), id: z.string(), turn: z.number(), text: z.string() }),
  z.object({
    kind: z.literal('tool'),
    id: z.string(),
    turn: z.number(),
    name: z.string(),
    input,
    status: z.enum(['running', 'done', 'error']),
    resultText: z.string().optional(),
    paths: z.array(z.string()),
  }),
  z.object({
    kind: z.literal('turnEnd'),
    id: z.string(),
    turn: z.number(),
    summary: z.string(),
    costUsd: z.number().optional(),
    paths: z.array(z.string()),
  }),
]);

export const PendingApprovalSchema = z.object({
  id: z.string(),
  toolName: z.string(),
  input,
  askedAt: z.number(),
  canAlwaysAllow: z.boolean(),
});

export const ApprovalDecisionSchema = z.discriminatedUnion('behavior', [
  z.object({ behavior: z.literal('allow'), always: z.boolean().optional() }),
  z.object({ behavior: z.literal('deny'), message: z.string() }),
]);

export const UsageInfoSchema = z.object({
  contextPct: z.number().optional(),
  fiveHourPct: z.number().optional(),
  weekPct: z.number().optional(),
  resetsAt: z.number().optional(),
});

export const ProxyStateSchema = z.enum(['starting', 'idle', 'running', 'needs_you', 'error']);

export const ProxySnapshotSchema = z.object({
  sessionId: z.string(),
  cwd: z.string(),
  harness: z.enum(['claude', 'codex']),
  state: ProxyStateSchema,
  items: z.array(ChatItemSchema),
  pending: z.array(PendingApprovalSchema),
  streamingText: z.string(),
  usage: UsageInfoSchema,
  slashCommands: z.array(z.string()),
  model: z.string(),
  turn: z.number(),
  error: z.string().optional(),
});

export const ProxyEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('items'), items: z.array(ChatItemSchema) }),
  z.object({ type: z.literal('streaming'), text: z.string() }),
  z.object({ type: z.literal('pending'), pending: z.array(PendingApprovalSchema) }),
  z.object({ type: z.literal('state'), state: ProxyStateSchema, error: z.string().optional() }),
  z.object({ type: z.literal('usage'), usage: UsageInfoSchema }),
  z.object({ type: z.literal('meta'), slashCommands: z.array(z.string()), model: z.string() }),
]);

/** Start params handed to the harness-proxy task. */
export const ProxyParamsSchema = z.object({
  sessionId: z.string().min(1),
  cwd: z.string().min(1),
  resume: z.boolean(),
  claudePath: z.string().min(1),
  model: z.string().optional(),
});

export const StatusSchema = z.object({ state: ProxyStateSchema, pending: z.number() });

export const SessionRowSchema = z.object({
  sessionId: z.string(),
  harness: z.enum(['claude', 'codex']),
  title: z.string(),
  cwd: z.string(),
  branch: z.string().optional(),
  lastActive: z.number(),
  diskBytes: z.number(),
  status: z.enum(['needs_you', 'working', 'watch_only', 'idle']),
});

/** Optional payload of the harness-index task: ids of our own running proxies. */
export const IndexLivePayloadSchema = z
  .object({ live: z.array(z.string()).optional() })
  .optional();

export const IndexDeletePayloadSchema = z.object({
  sessionId: z.string(),
  cwd: z.string(),
  live: z.array(z.string()).optional(),
});

/** Payload of the harness-index `history` call (read a watched transcript). */
export const IndexHistoryPayloadSchema = z.object({
  sessionId: z.string().min(1),
  cwd: z.string().min(1),
});

/** Reply of `history`: the rebuilt chat, or an error result (never a throw). */
export const IndexHistoryReplySchema = z.union([
  z.object({ items: z.array(ChatItemSchema), turn: z.number() }),
  z.object({ error: z.string() }),
]);

export const IndexTotalsSchema = z.object({
  claudeBytes: z.number(),
  sessionsOver50MB: z.number(),
});

// ---- type-level sync checks (both directions) ----
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Assert<T extends true> = T;
export type SchemaSyncChecks = [
  Assert<Same<z.infer<typeof ChatItemSchema>, ChatItem>>,
  Assert<Same<z.infer<typeof PendingApprovalSchema>, PendingApproval>>,
  Assert<Same<z.infer<typeof ApprovalDecisionSchema>, ApprovalDecision>>,
  Assert<Same<z.infer<typeof UsageInfoSchema>, UsageInfo>>,
  Assert<Same<z.infer<typeof ProxyStateSchema>, ProxyState>>,
  Assert<Same<z.infer<typeof ProxySnapshotSchema>, ProxySnapshot>>,
  Assert<Same<z.infer<typeof ProxyEventSchema>, ProxyEvent>>,
  Assert<Same<z.infer<typeof SessionRowSchema>, SessionRow>>,
];

// ---- Changes view queries (harness-index task) ----
export const DiffScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('lastTurn') }),
  z.object({ kind: z.literal('turn'), turn: z.number().int().nonnegative() }),
  z.object({ kind: z.literal('session') }),
  z.object({ kind: z.literal('uncommitted') }),
  z.object({ kind: z.literal('commit'), sha: z.string().regex(/^[0-9a-f]{4,64}$/i) }),
]);

/** Forms a ref name (refs/ugly-code/<id>/...), so keep it to safe characters. */
const RefSafeId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const ChangesTurnsPayloadSchema = z.object({ cwd: z.string().min(1), sessionId: RefSafeId });
export const ChangesDiffPayloadSchema = z.object({
  cwd: z.string().min(1),
  sessionId: RefSafeId,
  scope: DiffScopeSchema,
});
export const ChangesCommitsPayloadSchema = z.object({ cwd: z.string().min(1) });

const ErrorReply = z.object({ error: z.string() });
export const ChangesTurnsReplySchema = z.union([z.array(z.number()), ErrorReply]);
export const ChangesDiffReplySchema = z.union([
  z.object({ diff: z.string().nullable(), truncated: z.boolean().optional() }),
  ErrorReply,
]);
export const CommitInfoSchema = z.object({
  sha: z.string(),
  subject: z.string(),
  author: z.string(),
  date: z.string(),
});
export const ChangesCommitsReplySchema = z.union([z.array(CommitInfoSchema), ErrorReply]);
