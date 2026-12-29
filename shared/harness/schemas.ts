// Runtime (zod) mirrors of shared/harness/types.ts. The page client and the proxy
// task both validate payloads with these. The type-level checks at the bottom fail
// the typecheck if a schema and its interface drift apart.
import { CodexPermissionSchema } from './codexPermissions';
import { OutputBlockSchema } from './richOutput';
import { z } from 'zod';
import { UsageLimitsSchema } from './usageLimits';
import { isAbsoluteCliPath } from './cliPath';
import { SessionForkSchema } from './forks';
import { SessionChoiceSchema } from './sessionChoice';
import { WRITTEN_PATHS_MAX } from './turnWrites';
import type {
  ApprovalDecision,
  AssetJob,
  AssetSpendEntry,
  AssetSpendView,
  BudgetCap,
  ChoiceOutcome,
  ChatItem,
  PendingApproval,
  PendingChoice,
  ProxyEvent,
  ProxySnapshot,
  ProxyState,
  RecoveryPoint,
  SessionRow,
  SubagentItem,
  UndoPreview,
  UndoResult,
  UsageInfo,
} from './types';

const input = z.record(z.string(), z.unknown());

export const SubagentStatusSchema = z.enum([
  'running',
  'done',
  'failed',
  'stopped',
]);

export const SubagentItemSchema = z.object({
  kind: z.literal('subagent'),
  clipped: z.boolean().optional(),
  id: z.string(),
  turn: z.number(),
  description: z.string(),
  prompt: z.string(),
  subagentType: z.string().optional(),
  model: z.string().optional(),
  background: z.boolean(),
  status: SubagentStatusSchema,
  agentId: z.string().optional(),
  taskId: z.string().optional(),
  startedAt: z.number().optional(),
  endedAt: z.number().optional(),
  durationMs: z.number().optional(),
  toolUses: z.number(),
  activity: z.string().optional(),
  report: z.string().optional(),
});

export const ChatItemSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('user'),
    clipped: z.boolean().optional(),
    id: z.string(),
    turn: z.number(),
    text: z.string(),
  }),
  z.object({
    kind: z.literal('assistant'),
    clipped: z.boolean().optional(),
    blocks: z.array(OutputBlockSchema).optional(),
    generatedImage: z.string().optional(),
    id: z.string(),
    turn: z.number(),
    text: z.string(),
  }),
  z.object({
    kind: z.literal('tool'),
    id: z.string(),
    turn: z.number(),
    name: z.string(),
    input,
    status: z.enum(['running', 'done', 'error']),
    stopped: z.boolean().optional(),
    resultText: z.string().optional(),
    clipped: z.boolean().optional(),
    blocks: z.array(OutputBlockSchema).optional(),
    links: z.array(z.string()).optional(),
    paths: z.array(z.string()),
  }),
  z.object({
    kind: z.literal('turnEnd'),
    id: z.string(),
    turn: z.number(),
    costUsd: z.number().optional(),
    paths: z.array(z.string()),
    undoable: z.boolean().optional(),
  }),
  SubagentItemSchema,
]);

export const PendingChoiceSchema = z.object({
  title: z.string(),
  body: z.string(),
  options: z.array(z.object({ id: z.string(), label: z.string() })),
});

export const ChoiceOutcomeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('chosen'), optionId: z.string() }),
  z.object({ kind: z.literal('declined') }),
  z.object({ kind: z.literal('cancelled') }),
]);

export const PendingApprovalSchema = z.object({
  id: z.string(),
  toolName: z.string(),
  input,
  askedAt: z.number(),
  canAlwaysAllow: z.boolean(),
  incomplete: z.boolean().optional(),
  permissionUpdates: z.array(z.unknown()).optional(),
  elicitation: z
    .object({ schema: z.unknown(), url: z.string().optional() })
    .optional(),
  choice: PendingChoiceSchema.optional(),
});

export const PaidAssetKindSchema = z.enum([
  'image',
  'model3d',
  'sound',
  'music',
]);

export const BudgetCapSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('unset') }),
  z.object({ kind: z.literal('usd'), usd: z.number() }),
  z.object({ kind: z.literal('unlimited') }),
  z.object({ kind: z.literal('off') }),
]);

export const AssetSpendEntrySchema = z.object({
  id: z.string(),
  kind: PaidAssetKindSchema,
  path: z.string().optional(),
  costUsd: z.number(),
  estimated: z.boolean(),
  provider: z.string(),
  at: z.number(),
  ok: z.boolean(),
  key: z.string().optional(),
});

export const AssetJobSchema = z.object({
  id: z.string(),
  kind: PaidAssetKindSchema,
  label: z.string(),
  progress: z.number().optional(),
  stage: z.string().optional(),
  startedAt: z.number(),
});

export const AssetSpendViewSchema = z.object({
  cap: BudgetCapSchema,
  spentUsd: z.number(),
  entries: z.array(AssetSpendEntrySchema),
  running: z.array(AssetJobSchema),
  generated: z.array(z.string()).optional(),
});

export const ApprovalDecisionSchema = z.discriminatedUnion('behavior', [
  z.object({
    behavior: z.literal('allow'),
    always: z.boolean().optional(),
    answers: z.record(z.string(), z.string()).optional(),
  }),
  z.object({ behavior: z.literal('deny'), message: z.string() }),
]);

export const UsageInfoSchema = z.object({
  host: z
    .object({
      cpuPct: z.number().min(0).max(100).optional(),
      freeBytes: z.number().nonnegative().optional(),
    })
    .optional(),
  categories: z
    .array(z.object({ name: z.string(), tokens: z.number() }))
    .optional(),
  costUsd: z.number().optional(),
  lastCostUsd: z.number().optional(),
  contextPct: z.number().optional(),
  contextTokens: z.number().optional(),
  contextWindow: z.number().optional(),
  fiveHourPct: z.number().optional(),
  weekPct: z.number().optional(),
  fiveHourResetsAt: z.number().optional(),
  weekResetsAt: z.number().optional(),
  assets: AssetSpendViewSchema.optional(),
});

export const ProxyStateSchema = z.enum([
  'starting',
  'idle',
  'running',
  'needs_you',
  'error',
]);

export const ChatCursorSchema = z.object({
  run: z.string(),
  seq: z.number().int().nonnegative(),
});
export const ProxySnapshotSchema = z.object({
  earlier: z.boolean().optional(),
  cursor: ChatCursorSchema.optional(),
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
  queued: z.array(z.string()),
  steerToken: z.string().optional(),
  promptSuggestion: z.string().optional(),
  error: z.string().optional(),
  goal: z.string().optional(),
  warning: z.string().optional(),
  nestedAgents: z.array(SubagentItemSchema).optional(),
  choice: SessionChoiceSchema.optional(),
  codexPermissions: z
    .object({ sandbox: z.string(), approval: z.string() })
    .optional(),
  codexTurnMode: CodexPermissionSchema.optional(),
  codexTurnFullAccess: z.boolean().optional(),
  codexMode: CodexPermissionSchema.optional(),
  codexFullAccess: z.boolean().optional(),
  claudePermission: z.string().optional(),
  modelPending: z.string().optional(),
  cliVersion: z.string().optional(),
  noFork: z.string().optional(),
});

export const ProxyEventSchema = z
  .discriminatedUnion('type', [
    z.object({ type: z.literal('reset') }),
    z.object({ type: z.literal('items'), items: z.array(ChatItemSchema) }),
    z.object({ type: z.literal('streaming'), text: z.string() }),
    z.object({
      type: z.literal('pending'),
      pending: z.array(PendingApprovalSchema),
    }),
    z.object({
      type: z.literal('state'),
      codexTurnMode: CodexPermissionSchema.optional(),
      codexTurnFullAccess: z.boolean().optional(),
      state: ProxyStateSchema,
      error: z.string().optional(),
    }),
    z.object({
      type: z.literal('queued'),
      queued: z.array(z.string()),
      steerToken: z.string().optional(),
    }),
    z.object({ type: z.literal('suggestion'), text: z.string() }),
    z.object({ type: z.literal('goal'), objective: z.string().nullable() }),
    z.object({ type: z.literal('warning'), text: z.string() }),
    z.object({ type: z.literal('usage'), usage: UsageInfoSchema }),
    z.object({
      type: z.literal('meta'),
      slashCommands: z.array(z.string()),
      model: z.string(),
      choice: SessionChoiceSchema.optional(),
      codexMode: CodexPermissionSchema.optional(),
      codexFullAccess: z.boolean().optional(),
      claudePermission: z.string().optional(),
      modelPending: z.string().nullable().optional(),
      cliVersion: z.string().optional(),
      /** A new Codex session's thread id, once Codex has started the thread. */
      sessionId: z.string().optional(),
    }),
    z.object({
      type: z.literal('subItems'),
      toolUseId: z.string(),
      items: z.array(ChatItemSchema),
    }),
  ])
  .and(z.object({ cursor: ChatCursorSchema.optional() }));

/** Start params handed to the harness-proxy task. */
export const ProxyParamsSchema = z
  .object({
    upgrading: z.boolean().optional(),
    sessionId: z.string().min(1),
    cwd: z.string().min(1),
    resume: z.boolean(),
    /** Which CLI runs the session; absent from proxies started by older pages (Claude). */
    harness: z.enum(['claude', 'codex']).default('claude'),
    /** The harness's CLI by its full path; a bare name is never launched. */
    cliPath: z
      .string()
      .refine(isAbsoluteCliPath, {
        message: 'cliPath must be a full path to the CLI',
      })
      .optional(),
    /** The Claude Code CLI by its full path, as older pages send it. */
    claudePath: z
      .string()
      .refine(isAbsoluteCliPath, {
        message: 'claudePath must be a full path to the Claude Code CLI',
      })
      .optional(),
    model: z.string().optional(),
    /** The app origin; with it Studio hands the task the user's session token (reference uploads). */
    origin: z.string().optional(),
  })
  .refine((p) => p.cliPath !== undefined || p.claudePath !== undefined, {
    message: 'cliPath is required',
    path: ['cliPath'],
  });
export type ProxyTaskParams = z.infer<typeof ProxyParamsSchema>;

/** The CLI a proxy launches: `cliPath`, else an older page's `claudePath`. */
export function paramsCliPath(p: {
  cliPath?: string;
  claudePath?: string;
}): string {
  const path = p.cliPath ?? p.claudePath;
  if (path === undefined) throw new Error('no CLI path in proxy params');
  return path;
}

export const SubagentToolId = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9_-]+(?::[A-Za-z0-9_-]+)?$/);

export const AgentRowsSchema = z.array(
  z.object({
    id: SubagentToolId,
    description: z.string(),
    status: SubagentStatusSchema,
  }),
);

/** `lastTurnEndedAt`: epoch ms the proxy's last turn ended (absent until one does). */
export const StatusSchema = z
  .object({
    updatePreview: z.string().max(140).optional(),
    cursor: ChatCursorSchema.optional(),
    state: ProxyStateSchema,
    pending: z.number(),
    /** Sub-agents running now; absent from proxies started by an older build. */
    agents: z.number().optional(),
    agentNames: z.array(z.string()).optional(),
    agentRows: AgentRowsSchema.optional().catch(undefined),
    turnStartedAt: z.number().optional(),
    lastTurnEndedAt: z.number().optional(),
    // Presence (push notifications): absent from proxies started by an older build.
    lookingNow: z.boolean().optional(),
    remoteViewers: z.number().optional(),
    needsYouSince: z.number().optional(),
    lastLookedAt: z.number().optional(),
    /** Last moment a view was known to be visible; used for completion pushes. */
    lastVisibleAt: z.number().optional(),
    /** A Codex proxy's thread id, which a new session's task id (the page's id) is not. */
    sessionId: z.string().optional(),
    /** The account's 5-hour and weekly windows as this proxy last heard them. */
    limits: UsageLimitsSchema.optional(),
  })
  .transform((status) => {
    // Earlier Codex proxies could count the session itself as a child.
    if (!status.sessionId || !status.agentRows) return status;
    const suffix = ':' + status.sessionId;
    const rows = status.agentRows.filter((row) => !row.id.endsWith(suffix));
    if (rows.length === status.agentRows.length) return status;
    const running = rows.filter((row) => row.status === 'running');
    return {
      ...status,
      agentRows: rows,
      agents: running.length,
      agentNames: running
        .slice(0, 3)
        .map((row) => row.description.slice(0, 48)),
    };
  });

export const SessionRowSchema = z.object({
  guardianIds: z.array(z.string()).optional(),
  agents: z.number().optional(),
  agentNames: z.array(z.string()).optional(),
  sessionId: z.string(),
  harness: z.enum(['claude', 'codex']),
  title: z.string(),
  cwd: z.string(),
  branch: z.string().optional(),
  turnStartedAt: z.number().optional(),
  turnDurationMs: z.number().optional(),
  createdAt: z.number().optional(),
  lastActive: z.number(),
  diskBytes: z.number(),
  status: z.enum(['needs_you', 'working', 'idle', 'not_running']),
  fork: SessionForkSchema.optional(),
});

const SkippedPathSchema = z.object({
  path: z.string(),
  reason: z.enum([
    'nested-repo',
    'directory-in-the-way',
    'file-in-the-way',
    'symlink-in-path',
  ]),
});

export const UndoPreviewSchema = z.object({
  turn: z.number(),
  files: z.array(
    z.object({
      path: z.string(),
      action: z.enum(['restore', 'delete']),
      changedLater: z.boolean(),
      byTurn: z.boolean(),
    }),
  ),
  skipped: z.array(SkippedPathSchema),
});

export const UndoResultSchema = z.object({
  recoveryRef: z.string(),
  restored: z.array(z.string()),
  deleted: z.array(z.string()),
  skipped: z.array(SkippedPathSchema),
});

export const RecoveryPointSchema = z.object({
  ref: z.string(),
  kind: z.enum(['undo', 'restore']),
  turn: z.number().optional(),
  paths: z.array(z.string()),
  at: z.number(),
  fork: z.boolean().optional(),
});

/** Optional payload of the harness-index task: ids of our own running proxies. */
export const IndexLivePayloadSchema = z
  .object({ live: z.array(z.string()).optional() })
  .optional();

export const IndexDeletePayloadSchema = z.object({
  sessionId: z.string(),
  cwd: z.string(),
  live: z.array(z.string()).optional(),
  /** Absent (older pages): a Claude session. */
  harness: z.enum(['claude', 'codex']).default('claude'),
});

// ---- Favorites (harness-index task, ~/.ugly-code/favorites.json) ----
export const FavoriteIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
export const FavoritesFileSchema = z.object({
  v: z.literal(1),
  ids: z.array(FavoriteIdSchema),
});
export const SetFavoritePayloadSchema = z.object({
  sessionId: FavoriteIdSchema,
  favorite: z.boolean(),
});
export const FavoritesReplySchema = z.object({ ids: z.array(z.string()) });

// ---- Session names (harness-index task; Codex's live in ~/.ugly-code/titles.json) ----
/** As long as a listed title gets (title.ts cuts there too). */
export const TITLE_MAX = 80;
export const TitlesFileSchema = z.object({
  v: z.literal(1),
  titles: z.record(FavoriteIdSchema, z.string().min(1)),
});
export const RenameSessionPayloadSchema = z.object({
  sessionId: FavoriteIdSchema,
  title: z.string().trim().min(1).max(500),
});
export const RenameSessionReplySchema = z.union([
  z.object({ ok: z.literal(true), title: z.string() }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);

// ---- Seen (harness-index task, ~/.ugly-code/seen.json) ----
/** `since`: when seen-tracking started; anything that finished before it counts as seen. */
export const SeenStateSchema = z.object({
  since: z.number(),
  seen: z.record(FavoriteIdSchema, z.number()),
});
export const SeenFileSchema = SeenStateSchema.extend({ v: z.literal(1) });
export const MarkSeenPayloadSchema = z.object({
  sessionId: FavoriteIdSchema,
  at: z.number(),
});

export const IndexTotalsSchema = z.object({
  claudeBytes: z.number(),
  /** Absent from an older index task: none counted. */
  codexBytes: z.number().default(0),
  sessionsOver50MB: z.number(),
});

// ---- Sub-agent history (harness-index task) ----
const PlainId = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);
// Claude supplies a tool id. Codex combines the call and child thread ids.
// Neither component may contain a filesystem separator.
export const SubagentHistoryPayloadSchema = z.object({
  cwd: z.string().min(1),
  sessionId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  toolUseId: SubagentToolId,
  /** Codex: the sub-agent's thread id (its rollout ends with -<agentId>.jsonl). */
  agentId: PlainId.optional(),
  /** Absent: Claude (older pages). */
  harness: z.enum(['claude', 'codex']).optional(),
});
export const SubagentMetaSchema = z.object({
  agentId: z.string(),
  toolUseId: z.string(),
  description: z.string(),
  agentType: z.string().optional(),
  model: z.string().optional(),
  background: z.boolean(),
  finished: z.boolean(),
  parentAgentId: z.string().optional(),
  path: z.string(),
});
export const SubagentHistoryReplySchema = z.union([
  z.object({
    meta: SubagentMetaSchema.nullable(),
    items: z.array(ChatItemSchema),
    omitted: z.number(),
    bytes: z.number(),
  }),
  z.object({ error: z.string() }),
]);

// ---- type-level sync checks (both directions) ----
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Assert<T extends true> = T;
export type SchemaSyncChecks = [
  Assert<Same<z.infer<typeof ChatItemSchema>, ChatItem>>,
  Assert<Same<z.infer<typeof SubagentItemSchema>, SubagentItem>>,
  Assert<Same<z.infer<typeof PendingApprovalSchema>, PendingApproval>>,
  Assert<Same<z.infer<typeof PendingChoiceSchema>, PendingChoice>>,
  Assert<Same<z.infer<typeof ChoiceOutcomeSchema>, ChoiceOutcome>>,
  Assert<Same<z.infer<typeof BudgetCapSchema>, BudgetCap>>,
  Assert<Same<z.infer<typeof AssetSpendEntrySchema>, AssetSpendEntry>>,
  Assert<Same<z.infer<typeof AssetJobSchema>, AssetJob>>,
  Assert<Same<z.infer<typeof AssetSpendViewSchema>, AssetSpendView>>,
  Assert<Same<z.infer<typeof ApprovalDecisionSchema>, ApprovalDecision>>,
  Assert<Same<z.infer<typeof UsageInfoSchema>, UsageInfo>>,
  Assert<Same<z.infer<typeof ProxyStateSchema>, ProxyState>>,
  Assert<Same<z.infer<typeof ProxySnapshotSchema>, ProxySnapshot>>,
  Assert<Same<z.infer<typeof ProxyEventSchema>, ProxyEvent>>,
  Assert<Same<z.infer<typeof SessionRowSchema>, SessionRow>>,
  Assert<Same<z.infer<typeof UndoPreviewSchema>, UndoPreview>>,
  Assert<Same<z.infer<typeof UndoResultSchema>, UndoResult>>,
  Assert<Same<z.infer<typeof RecoveryPointSchema>, RecoveryPoint>>,
];

// ---- Changes view queries (harness-index task) ----
export const DiffScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('lastTurn') }),
  z.object({ kind: z.literal('turn'), turn: z.number().int().nonnegative() }),
  z.object({ kind: z.literal('session') }),
  z.object({ kind: z.literal('uncommitted') }),
  z.object({
    kind: z.literal('written'),
    paths: z.array(z.string().min(1).max(4096)).max(WRITTEN_PATHS_MAX),
  }),
  z.object({
    kind: z.literal('commit'),
    sha: z.string().regex(/^[0-9a-f]{4,64}$/i),
  }),
]);

/** Forms a ref name (refs/ugly-code/<id>/...), so keep it to safe characters. */
const RefSafeId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const ChangesTurnsPayloadSchema = z.object({
  cwd: z.string().min(1),
  sessionId: RefSafeId,
});
export const ChangesDiffPayloadSchema = z.object({
  cwd: z.string().min(1),
  sessionId: RefSafeId,
  scope: DiffScopeSchema,
  /** The session's own folder (`cwd` is the repo): 'written' then covers its commits. */
  sessionCwd: z.string().min(1).optional(),
});
export const ChangesCommitsPayloadSchema = z.object({ cwd: z.string().min(1) });
export const ChangedSincePayloadSchema = z.object({
  cwd: z.string().min(1),
  sessionId: RefSafeId,
});

const ErrorReply = z.object({ error: z.string() });
export const ChangesTurnsReplySchema = z.union([
  z.array(z.number()),
  ErrorReply,
]);
export const ChangesDiffReplySchema = z.union([
  z.object({
    diff: z.string().nullable(),
    truncated: z.boolean().optional(),
    /** 'written' scope: files of the diff whose changes are all in commits. */
    committed: z.array(z.string()).optional(),
  }),
  ErrorReply,
]);
export const CommitInfoSchema = z.object({
  sha: z.string(),
  subject: z.string(),
  author: z.string(),
  date: z.string(),
});
export const ChangesCommitsReplySchema = z.union([
  z.array(CommitInfoSchema),
  ErrorReply,
]);

/** Reply of `changedSince`: files new/edited since the first snapshot; null when the session has none. */
export const ChangedSinceReplySchema = z.union([
  z.object({
    changes: z
      .object({
        root: z.string(),
        entries: z.array(
          z.object({ path: z.string(), change: z.enum(['new', 'edited']) }),
        ),
      })
      .nullable(),
  }),
  ErrorReply,
]);

/** `repos`: the git repos a session works in (cwd's repo, or, for a folder of repos, the touched and dirty ones). */
export const SessionReposPayloadSchema = z.object({
  cwd: z.string().min(1),
  paths: z.array(z.string()).max(5000),
  /** With it, the files the session changed by other means count too. */
  sessionId: RefSafeId.optional(),
});

/** `sessionWork`: every file a session changed, committed or not, from its whole transcript. */
export const SessionWorkPayloadSchema = z.object({
  cwd: z.string().min(1),
  sessionId: RefSafeId,
});
export const SessionWorkReplySchema = z.object({
  /** Files that exist now. */
  files: z.array(
    z.object({
      path: z.string(),
      change: z.enum(['new', 'edited']),
      committed: z.boolean(),
    }),
  ),
  filesOmitted: z.number(),
  /** Paths the agent named, and where that file is now (its worktree may be gone). */
  moved: z.array(z.tuple([z.string(), z.string()])),
  /** Changed files that are not there now. */
  absent: z.array(z.string()),
  /** How many of those belong inside the session's folder (never cut short). */
  absentInside: z.number(),
  /** Shell commands the session ran. */
  commands: z.number(),
});
export const SessionReposReplySchema = z.union([
  z.object({ kind: z.literal('single'), root: z.string() }),
  z.object({
    kind: z.literal('multi'),
    repos: z.array(
      z.object({ root: z.string(), touched: z.number(), dirty: z.number() }),
    ),
    partial: z.boolean(),
  }),
  ErrorReply,
]);
