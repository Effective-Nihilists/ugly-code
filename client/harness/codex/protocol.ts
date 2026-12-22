// The parts of the `codex app-server` protocol ugly-code reads, pinned from
// `codex app-server generate-ts` (codex-cli 0.179.0, 2026-12-20). Never vendor
// the generated tree: every schema here is non-strict (unknown keys are
// dropped, never rejected) and a field we do not need to trust is optional, so
// a newer Codex that adds fields still parses. Everything arriving from the
// app-server goes through these with safeParse; nothing is cast.
import { z } from 'zod';

/** JSON-RPC request id: Codex sends numbers or strings. */
export const RequestIdSchema = z.union([z.string(), z.number()]);
export type RequestId = z.infer<typeof RequestIdSchema>;

const str = z.string();
const optStr = z.string().nullish();
const optNum = z.number().nullish();

// ---------------------------------------------------------------------------
// Thread items

/** UserInput: only text is read; other kinds keep their type. */
export const UserInputSchema = z.looseObject({
  type: z.string(),
  text: z.string().optional(),
  path: z.string().optional(),
  url: z.string().optional(),
  name: z.string().optional(),
});
export type UserInput = z.infer<typeof UserInputSchema>;

export const PatchChangeKindSchema = z.looseObject({
  type: z.string(),
  move_path: optStr,
});

export const FileUpdateChangeSchema = z.object({
  path: str,
  kind: PatchChangeKindSchema,
  diff: z.string().optional(),
});
export type FileUpdateChange = z.infer<typeof FileUpdateChangeSchema>;

export const CollabAgentStateSchema = z.object({
  status: str,
  message: optStr,
});
export type CollabAgentState = z.infer<typeof CollabAgentStateSchema>;

export const WebSearchActionSchema = z.looseObject({
  type: z.string(),
  query: optStr,
  queries: z.array(z.string()).nullish(),
  url: optStr,
  pattern: optStr,
});

const itemTimes = {
  startedAtMs: optNum,
  completedAtMs: optNum,
};

export const UserMessageItemSchema = z.object({
  type: z.literal('userMessage'),
  id: str,
  content: z.array(UserInputSchema).default([]),
  ...itemTimes,
});

export const AgentMessageItemSchema = z.object({
  type: z.literal('agentMessage'),
  id: str,
  text: z.string().default(''),
  phase: optStr,
  ...itemTimes,
});

export const ReasoningItemSchema = z.object({
  type: z.literal('reasoning'),
  id: str,
  summary: z.array(z.string()).default([]),
  content: z.array(z.string()).default([]),
  ...itemTimes,
});

export const CommandExecutionItemSchema = z.object({
  type: z.literal('commandExecution'),
  id: str,
  command: z.string().default(''),
  cwd: optStr,
  status: z.string().optional(),
  aggregatedOutput: optStr,
  exitCode: optNum,
  durationMs: optNum,
  ...itemTimes,
});

export const FileChangeItemSchema = z.object({
  type: z.literal('fileChange'),
  id: str,
  changes: z.array(FileUpdateChangeSchema).default([]),
  status: z.string().optional(),
  ...itemTimes,
});

export const McpToolCallItemSchema = z.object({
  type: z.literal('mcpToolCall'),
  id: str,
  server: str,
  tool: str,
  status: z.string().optional(),
  arguments: z.unknown().optional(),
  result: z
    .looseObject({
      content: z.array(z.unknown()).default([]),
      structuredContent: z.unknown().optional(),
    })
    .nullish(),
  error: z.looseObject({ message: z.string() }).nullish(),
  durationMs: optNum,
  ...itemTimes,
});

export const WebSearchItemSchema = z.object({
  type: z.literal('webSearch'),
  id: str,
  query: z.string().default(''),
  action: WebSearchActionSchema.nullish(),
  ...itemTimes,
});

export const ImageViewItemSchema = z.object({
  type: z.literal('imageView'),
  id: str,
  path: str,
  ...itemTimes,
});

export const CollabAgentToolCallItemSchema = z.object({
  type: z.literal('collabAgentToolCall'),
  id: str,
  /** spawnAgent | sendInput | resumeAgent | wait | closeAgent | ... */
  tool: str,
  status: z.string().optional(),
  senderThreadId: z.string().optional(),
  receiverThreadIds: z.array(z.string()).default([]),
  prompt: optStr,
  model: optStr,
  reasoningEffort: optStr,
  agentsStates: z.record(z.string(), CollabAgentStateSchema).default({}),
  ...itemTimes,
});

export const PlanItemSchema = z.object({
  type: z.literal('plan'),
  id: str,
  text: z.string().default(''),
  ...itemTimes,
});

export const ContextCompactionItemSchema = z.object({
  type: z.literal('contextCompaction'),
  id: str,
  ...itemTimes,
});

export const KnownThreadItemSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('enteredReviewMode'), id: str, review: str }),
  z.object({ type: z.literal('exitedReviewMode'), id: str, review: str }),
  z.object({ type: z.literal('sleep'), id: str, durationMs: z.number() }),
  z.object({
    type: z.literal('hookPrompt'),
    id: str,
    fragments: z.array(z.unknown()).transform(() => []),
  }),
  z.object({
    type: z.literal('functionCallOutput'),
    id: str,
    name: str,
    output: z.unknown(),
  }),
  z.object({
    type: z.literal('dynamicToolCall'),
    id: str,
    tool: str,
    namespace: optStr,
    arguments: z.unknown(),
    status: optStr,
    contentItems: z.array(z.unknown()).nullish(),
    success: z.boolean().nullish(),
  }),
  z.object({
    type: z.literal('subAgentActivity'),
    id: str,
    agentThreadId: str,
    agentPath: str,
    model: optStr,
    kind: z.enum(['started', 'completed', 'interacted', 'interrupted']),
    ...itemTimes,
  }),
  UserMessageItemSchema,
  AgentMessageItemSchema,
  ReasoningItemSchema,
  CommandExecutionItemSchema,
  FileChangeItemSchema,
  McpToolCallItemSchema,
  WebSearchItemSchema,
  ImageViewItemSchema,
  z.object({
    type: z.literal('imageGeneration'),
    id: str,
    status: str.optional(),
    savedPath: optStr,
    result: optStr,
    ...itemTimes,
  }),
  CollabAgentToolCallItemSchema,
  PlanItemSchema,
  ContextCompactionItemSchema,
]);

/**
 * An item ugly-code does not map (a type
 * from a newer Codex, or a known type whose shape moved). `rawType` keeps the
 * Codex type for logs; `type` is always 'other' so the union narrows cleanly.
 */
export const OtherThreadItemSchema = z
  .looseObject({ type: z.string(), id: z.string().optional() })
  .transform((raw) => ({
    type: 'other' as const,
    rawType: raw.type,
    id: raw.id,
    raw,
  }));

export const ThreadItemSchema = z.union([
  KnownThreadItemSchema,
  OtherThreadItemSchema,
]);
export type ThreadItem = z.infer<typeof ThreadItemSchema>;
export type ThreadItemOf<T extends ThreadItem['type']> = Extract<
  ThreadItem,
  { type: T }
>;

// ---------------------------------------------------------------------------
// Threads and turns

export const TurnErrorSchema = z.object({
  message: z.string().default(''),
  codexErrorInfo: z.unknown().optional(),
  additionalDetails: optStr,
});
export type TurnError = z.infer<typeof TurnErrorSchema>;

/** completed | interrupted | failed | inProgress */
export const TurnSchema = z.object({
  id: str,
  items: z.array(ThreadItemSchema).default([]),
  status: z.string(),
  error: TurnErrorSchema.nullish(),
  startedAt: optNum,
  completedAt: optNum,
  durationMs: optNum,
});
export type Turn = z.infer<typeof TurnSchema>;

export const ThreadSchema = z.object({
  id: str,
  forkedFromId: optStr,
  parentThreadId: optStr,
  preview: z.string().optional(),
  model: optStr,
  reasoningEffort: optStr,
  createdAt: optNum,
  updatedAt: optNum,
  path: optStr,
  cwd: z.string().optional(),
  cliVersion: z.string().optional(),
  agentNickname: optStr,
  name: optStr,
  turns: z.array(TurnSchema).default([]),
});
export type Thread = z.infer<typeof ThreadSchema>;

// ---------------------------------------------------------------------------
// Client request results

export const InitializeResultSchema = z.object({
  userAgent: z.string().optional(),
  codexHome: z.string().optional(),
  platformFamily: z.string().optional(),
  platformOs: z.string().optional(),
});
export type InitializeResult = z.infer<typeof InitializeResultSchema>;

/** thread/start, thread/resume and thread/fork answer the same shape. */
export const ThreadSessionResultSchema = z.object({
  thread: ThreadSchema,
  approvalPolicy: z
    .union([
      z.string(),
      z.object({ granular: z.record(z.string(), z.boolean()) }),
    ])
    .optional(),
  sandbox: z.object({ type: z.string() }).loose().optional(),
  model: z.string().optional(),
  modelProvider: z.string().optional(),
  cwd: z.string().optional(),
  reasoningEffort: optStr,
});
export type ThreadSessionResult = z.infer<typeof ThreadSessionResultSchema>;
export const ThreadStartResultSchema = ThreadSessionResultSchema;
export const ThreadResumeResultSchema = ThreadSessionResultSchema;
export const ThreadForkResultSchema = ThreadSessionResultSchema;

export const ThreadReadResultSchema = z.object({ thread: ThreadSchema });

/** thread/turns/list: one page of turns (no items with itemsView notLoaded). */
export const ThreadTurnsListResultSchema = z.object({
  data: z.array(TurnSchema),
  nextCursor: z.string().nullish(),
});
export type ThreadTurnsListResult = z.infer<typeof ThreadTurnsListResultSchema>;
export type ThreadReadResult = z.infer<typeof ThreadReadResultSchema>;

export const TurnStartResultSchema = z.object({ turn: TurnSchema });
export type TurnStartResult = z.infer<typeof TurnStartResultSchema>;

/** review/start: the review runs as a turn on the same thread (inline delivery). */
export const ReviewStartResultSchema = z.object({
  turn: TurnSchema,
  reviewThreadId: z.string().optional(),
});

export const ReasoningEffortOptionSchema = z.object({
  reasoningEffort: str,
  description: z.string().optional(),
});

export const ModelSchema = z.object({
  id: str,
  model: z.string().optional(),
  displayName: z.string().optional(),
  description: z.string().optional(),
  inputModalities: z.array(z.string()).optional(),
  hidden: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  supportedReasoningEfforts: z.array(ReasoningEffortOptionSchema).default([]),
  defaultReasoningEffort: optStr,
});
export type CodexModel = z.infer<typeof ModelSchema>;

export const ModelListResultSchema = z.object({
  data: z.array(ModelSchema).default([]),
  nextCursor: optStr,
});
export type ModelListResult = z.infer<typeof ModelListResultSchema>;

// ---------------------------------------------------------------------------
// Notifications

const turnNotification = z.object({ threadId: str, turn: TurnSchema });

const itemNotification = z.object({
  threadId: str,
  turnId: str,
  item: ThreadItemSchema,
});

export const TokenUsageBreakdownSchema = z.object({
  totalTokens: z.number(),
  inputTokens: z.number().optional(),
  cachedInputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  reasoningOutputTokens: z.number().optional(),
});

export const RateLimitWindowSchema = z.object({
  usedPercent: z.number(),
  windowDurationMins: optNum,
  /** Unix seconds. */
  resetsAt: optNum,
});
export type RateLimitWindow = z.infer<typeof RateLimitWindowSchema>;

export const RateLimitSnapshotSchema = z.object({
  limitId: optStr,
  primary: RateLimitWindowSchema.nullish(),
  secondary: RateLimitWindowSchema.nullish(),
});
export type RateLimitSnapshot = z.infer<typeof RateLimitSnapshotSchema>;

const step = { threadId: str, turnId: str, itemId: str };
export const NotificationSchema = z.discriminatedUnion('method', [
  z.object({
    method: z.literal('turn/plan/updated'),
    params: z.object({
      threadId: str,
      turnId: str,
      explanation: optStr,
      plan: z.array(z.object({ step: str, status: str })),
    }),
  }),
  z.object({
    method: z.literal('item/plan/delta'),
    params: z.object({ ...step, delta: str }),
  }),
  z.object({
    method: z.literal('item/mcpToolCall/progress'),
    params: z.object({ ...step, message: str }),
  }),
  z.object({
    method: z.literal('item/fileChange/patchUpdated'),
    params: z.object({ ...step, changes: z.array(FileUpdateChangeSchema) }),
  }),
  z.object({
    method: z.enum([
      'item/commandExecution/outputDelta',
      'item/fileChange/outputDelta',
    ]),
    params: z.object({ ...step, delta: str }),
  }),
  z.object({
    method: z.literal('model/rerouted'),
    params: z.object({
      threadId: str,
      turnId: str,
      fromModel: str,
      toModel: str,
    }),
  }),
  z.object({
    method: z.literal('configWarning'),
    params: z.object({
      threadId: optStr,
      summary: str,
      details: optStr,
      path: optStr,
    }),
  }),
  z.object({ method: z.literal('turn/started'), params: turnNotification }),
  z.object({ method: z.literal('turn/completed'), params: turnNotification }),
  z.object({ method: z.literal('item/started'), params: itemNotification }),
  z.object({ method: z.literal('item/completed'), params: itemNotification }),
  z.object({
    method: z.literal('item/agentMessage/delta'),
    params: z.object({
      threadId: str,
      turnId: str,
      itemId: str,
      delta: z.string(),
    }),
  }),
  z.object({
    method: z.literal('thread/tokenUsage/updated'),
    params: z.object({
      threadId: str,
      turnId: z.string().optional(),
      tokenUsage: z.object({
        total: TokenUsageBreakdownSchema,
        last: TokenUsageBreakdownSchema.optional(),
        modelContextWindow: optNum,
      }),
    }),
  }),
  z.object({
    method: z.literal('account/rateLimits/updated'),
    params: z.object({ rateLimits: RateLimitSnapshotSchema }),
  }),
  z.object({
    method: z.literal('error'),
    params: z.object({
      error: TurnErrorSchema,
      willRetry: z.boolean().default(false),
      threadId: z.string().optional(),
      turnId: z.string().optional(),
    }),
  }),
  z.object({
    method: z.literal('warning'),
    params: z.object({ threadId: optStr, message: z.string() }),
  }),
  z.object({
    method: z.literal('serverRequest/resolved'),
    params: z.object({
      threadId: z.string().optional(),
      requestId: RequestIdSchema,
    }),
  }),
]);
export type CodexNotification = z.infer<typeof NotificationSchema>;
export type CodexNotificationMethod = CodexNotification['method'];

/**
 * A notification ugly-code reads, typed; null for a method we ignore or a
 * shape that did not parse.
 */
export function parseNotification(
  method: string,
  params: unknown,
): CodexNotification | null {
  const r = NotificationSchema.safeParse({ method, params });
  return r.success ? r.data : null;
}

// ---------------------------------------------------------------------------
// Server requests (need an answer)

const turnScoped = { threadId: str, turnId: str, itemId: str };

export const CommandApprovalParamsSchema = z.object({
  ...turnScoped,
  approvalId: optStr,
  reason: optStr,
  command: optStr,
  environmentId: optStr,
  kind: z.unknown().optional(),
  commandActions: z.unknown().optional(),
  networkApprovalContext: z.unknown().optional(),
  proposedExecpolicyAmendment: z.unknown().optional(),
  proposedNetworkPolicyAmendments: z.unknown().optional(),
  additionalPermissions: z.unknown().optional(),
  availableDecisions: z.array(z.unknown()).nullish(),
  cwd: optStr,
});

export const FileChangeApprovalParamsSchema = z.object({
  ...turnScoped,
  reason: optStr,
  grantRoot: optStr,
});

/**
 * One `entries` item of a 0.179 file-system request: `{ path, access }` where path
 * is `{ type: 'path', path }`, `{ type: 'glob_pattern', pattern }` or
 * `{ type: 'special', value: { kind, ... } }`. Read loosely: an entry we cannot
 * name is still echoed back on approve.
 */
export const FileSystemEntrySchema = z.looseObject({
  access: z.string(),
  path: z.union([
    z.looseObject({ type: z.literal('path'), path: z.string() }),
    z.looseObject({ type: z.literal('glob_pattern'), pattern: z.string() }),
    z.looseObject({
      type: z.literal('special'),
      value: z.looseObject({
        kind: z.string(),
        path: z.string().nullish(),
        subpath: z.string().nullish(),
      }),
    }),
  ]),
});
export type FileSystemEntry = z.infer<typeof FileSystemEntrySchema>;

/**
 * Loose throughout: approve echoes the request back as received, so a field this
 * build does not know (globScanMaxDepth, a newer one) is never dropped.
 * `read` / `write` are deprecated in 0.179 in favour of `entries`.
 */
export const RequestPermissionProfileSchema = z.looseObject({
  network: z.looseObject({ enabled: z.boolean().nullish() }).nullish(),
  fileSystem: z
    .looseObject({
      read: z.array(z.string()).nullish(),
      write: z.array(z.string()).nullish(),
      globScanMaxDepth: z.number().nullish(),
      entries: z.array(z.unknown()).nullish(),
    })
    .nullish(),
});
export type RequestPermissionProfile = z.infer<
  typeof RequestPermissionProfileSchema
>;

export const PermissionsApprovalParamsSchema = z.object({
  ...turnScoped,
  cwd: optStr,
  reason: optStr,
  permissions: RequestPermissionProfileSchema,
});

export const UserInputQuestionSchema = z.object({
  id: str,
  header: z.string().default(''),
  question: z.string().default(''),
  isOther: z.boolean().default(false),
  isSecret: z.boolean().default(false),
  options: z
    .array(z.object({ label: str, description: z.string().default('') }))
    .nullish(),
});
export type UserInputQuestion = z.infer<typeof UserInputQuestionSchema>;

export const RequestUserInputParamsSchema = z.object({
  ...turnScoped,
  questions: z.array(UserInputQuestionSchema),
  isBlocking: z.boolean().optional(),
});

/** mode is form | openai/form | openaiForm | url. */
export const ElicitationParamsSchema = z.object({
  threadId: str,
  turnId: optStr,
  serverName: str,
  mode: str,
  message: z.string().default(''),
  requestedSchema: z.unknown().optional(),
  url: z.string().optional(),
  elicitationId: z.string().optional(),
});

export const ExecCommandApprovalParamsSchema = z.object({
  conversationId: str,
  callId: str,
  approvalId: optStr,
  command: z.array(z.string()),
  cwd: z.string().default(''),
  reason: optStr,
});

export const ApplyPatchApprovalParamsSchema = z.object({
  conversationId: str,
  callId: str,
  fileChanges: z.record(z.string(), z.looseObject({ type: z.string() })),
  reason: optStr,
  grantRoot: optStr,
});

export const ServerRequestSchema = z.discriminatedUnion('method', [
  z.object({
    method: z.literal('item/commandExecution/requestApproval'),
    params: CommandApprovalParamsSchema,
  }),
  z.object({
    method: z.literal('item/fileChange/requestApproval'),
    params: FileChangeApprovalParamsSchema,
  }),
  z.object({
    method: z.literal('item/permissions/requestApproval'),
    params: PermissionsApprovalParamsSchema,
  }),
  z.object({
    method: z.literal('item/tool/requestUserInput'),
    params: RequestUserInputParamsSchema,
  }),
  z.object({
    method: z.literal('mcpServer/elicitation/request'),
    params: ElicitationParamsSchema,
  }),
  z.object({
    method: z.literal('execCommandApproval'),
    params: ExecCommandApprovalParamsSchema,
  }),
  z.object({
    method: z.literal('applyPatchApproval'),
    params: ApplyPatchApprovalParamsSchema,
  }),
]);
export type CodexServerRequest = z.infer<typeof ServerRequestSchema>;
export type CodexServerRequestMethod = CodexServerRequest['method'];
export type ServerRequestParams<M extends CodexServerRequestMethod> = Extract<
  CodexServerRequest,
  { method: M }
>['params'];

export function parseServerRequest(
  method: string,
  params: unknown,
): CodexServerRequest | null {
  const r = ServerRequestSchema.safeParse({ method, params });
  return r.success ? r.data : null;
}

// ---------------------------------------------------------------------------
// Answers we send (typed, not parsed: they go out, not in)

/** item/commandExecution and item/fileChange approvals. */
export type ApprovalDecision =
  'accept' | 'acceptForSession' | 'decline' | 'cancel';
export interface ApprovalResponse {
  decision: ApprovalDecision;
}

/** Legacy execCommandApproval / applyPatchApproval. */
export type LegacyReviewDecision =
  | 'approved'
  | 'approved_for_session'
  | 'abort'
  | { denied: { rejection: string } };
export interface LegacyApprovalResponse {
  decision: LegacyReviewDecision;
}

export interface PermissionsApprovalResponse {
  /** Granted: the requested profile echoed back as received (no null members). */
  permissions: Record<string, unknown>;
  scope: 'turn' | 'session';
}

/** Answers keyed by question id. */
export interface RequestUserInputResponse {
  answers: Record<string, { answers: string[] }>;
}

export interface ElicitationResponse {
  action: 'accept' | 'decline' | 'cancel';
  content: unknown;
  _meta: unknown;
}
