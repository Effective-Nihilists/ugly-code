// Harness-neutral fork types, schemas and the conversation-copy interface.
// Git, worktrees, compare and Keep are shared; a harness supplies only a
// ConversationForker (client/harness/forks/claudeForker.ts, codexForker.ts),
// registered in the harness-index task. Design:
// docs/superpowers/specs/2026-12-20-harness-ui-forks-design.md
import { z } from 'zod';
import type { HarnessKind, SkippedPath } from './types';

export type ForkStatus = 'active' | 'kept' | 'discarded';

const HarnessSchema = z.enum(['claude', 'codex']);
const ForkStatusSchema = z.enum(['active', 'kept', 'discarded']);
const AbsPath = z
  .string()
  .refine((p) => p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p), {
    message: 'must be an absolute path',
  });

export const ForkRecordSchema = z.object({
  forkId: z.string(),
  harness: HarnessSchema,
  sourceSessionId: z.string(),
  rootSessionId: z.string(),
  sourceTurn: z.number().int().nonnegative(),
  repoRoot: AbsPath,
  sourceCwd: AbsPath,
  /** The fork's cwd inside its worktree. */
  cwd: AbsPath,
  worktree: AbsPath,
  baseCommit: z.string(),
  baseIsTurnEnd: z.boolean(),
  title: z.string(),
  createdAt: z.number(),
  status: ForkStatusSchema,
  endedAt: z.number().optional(),
  keepBase: z.string().optional(),
});
export interface ForkRecord {
  forkId: string;
  harness: HarnessKind;
  sourceSessionId: string;
  rootSessionId: string;
  sourceTurn: number;
  repoRoot: string;
  sourceCwd: string;
  cwd: string;
  worktree: string;
  baseCommit: string;
  baseIsTurnEnd: boolean;
  title: string;
  createdAt: number;
  status: ForkStatus;
  endedAt?: number;
  /**
   * Where Keep counts this side's changes from, set when the fork it was made
   * from is deleted (else the chain of records says it).
   */
  keepBase?: string;
}

/** What a session row says about being a fork. */
export const SessionForkSchema = z.object({
  sourceSessionId: z.string(),
  rootSessionId: z.string(),
  status: ForkStatusSchema,
  sourceTitle: z.string().optional(),
  /** When the fork was made: activity after it is the fork's own. */
  createdAt: z.number().optional(),
  /** The repo it works on: its own folder is a worktree named by an id. */
  repoRoot: z.string().optional(),
});
export interface SessionFork {
  sourceSessionId: string;
  rootSessionId: string;
  status: ForkStatus;
  sourceTitle?: string;
  createdAt?: number;
  repoRoot?: string;
}

export interface ConversationForker {
  harness: HarnessKind;
  /** Copy the conversation through `turn` (0 = none) into a new session that will run in `newCwd`. */
  fork(req: {
    sourceSessionId: string;
    sourceCwd: string;
    turn: number;
    title: string;
    newCwd: string;
  }): Promise<{ sessionId: string }>;
}

export const CODEX_FORK_NEEDS_A_TURN = 'Codex forks start from a finished turn';

/** Keep refuses a pair where either fork was already kept or discarded. */
export const KEEP_SETTLED = 'Keep already ran for one of these';

/** Keep writes into the folder the family's first session works in. */
export const KEEP_WAIT_ORIGINAL = 'Wait for the original to finish';

/**
 * Whether a fork from `turn` can be offered. Codex cannot fork from turn 0
 * (ruling in client/harness/forks/codexForker.ts); Claude can.
 */
export function forkTurnAllowed(h: HarnessKind, turn: number): boolean {
  return h === 'codex' ? turn >= 1 : turn >= 0;
}

export const FORK_TURNS_UNKNOWN = 'Turns here could not be counted';

/**
 * Why Fork from `turn` is not offered, or undefined when it is. `noFork` is the
 * session's own refusal (ProxySnapshot.noFork: its turn numbers are unknown).
 */
export function forkBlockedReason(
  h: HarnessKind,
  turn: number,
  noFork?: string,
): string | undefined {
  if (noFork !== undefined) return FORK_TURNS_UNKNOWN;
  if (!forkTurnAllowed(h, turn))
    return h === 'codex' ? CODEX_FORK_NEEDS_A_TURN : 'Nothing to fork yet';
  return undefined;
}

// ---- Payloads ----
export const ForkCreatePayloadSchema = z.object({
  harness: HarnessSchema,
  sessionId: z.string().min(1),
  cwd: z.string().min(1),
  turn: z.number().int().nonnegative(),
  title: z.string(),
  prompt: z.string().optional(),
});
export const ForkListPayloadSchema = z.object({
  rootSessionId: z.string().optional(),
});
const SideRef = z.object({
  sessionId: z.string().min(1),
  cwd: z.string().min(1),
});
export const ForkComparePayloadSchema = z.object({ a: SideRef, b: SideRef });
export const ForkDiffPayloadSchema = ForkComparePayloadSchema;
export const ForkKeepPayloadSchema = z.object({
  /** The same sides Compare showed, so Keep reads the same trees. */
  keep: SideRef,
  other: SideRef,
  /** Session ids that are busy (working or waiting on the user). */
  live: z.array(z.string()),
});

// ---- Results ----
export interface ForkFile {
  /** Repo-relative. */
  path: string;
  abs: string;
  added: number;
  removed: number;
  kind: 'added' | 'modified' | 'deleted';
  /** Phone: outside the folder its session may read, so it cannot be opened there. */
  outside?: boolean;
}
export interface ForkSide {
  sessionId: string;
  title: string;
  cwd: string;
  status: ForkStatus | 'source';
  summary: string;
  files: ForkFile[];
  added: number;
  removed: number;
  baseNote?: string;
  /** How many files changed, when `files` was cut to fit a phone reply. */
  fileCount?: number;
  /** Files git ignores that only this side's folder has (the first few); Keep deletes them with it. */
  ignored?: string[];
  /** How many of those there are. */
  ignoredCount?: number;
  /** The session was deleted: it cannot be kept. */
  gone?: boolean;
}
export interface ForkCompare {
  a: ForkSide;
  b: ForkSide;
  baseCommit: string;
  /** How many paths either side changed, when a side's `files` was cut. */
  changedPaths?: number;
  /** How many files Keep A and Keep B would write or delete in the main folder. */
  keep?: { a: number; b: number };
  /** How many of those it would delete there. */
  keepDeletes?: { a: number; b: number };
}
export interface ForkDiff {
  text: string;
  truncated: boolean;
}
export type ForkKeepResult =
  | {
      ok: true;
      recoveryRef: string;
      written: string[];
      deleted: string[];
      /** Paths Keep left alone (nested repo, folder in the way, ...). */
      skipped: SkippedPath[];
      /** How many were left alone, when `skipped` was cut to fit a phone reply. */
      skippedCount?: number;
      /** Fork folders not removed: they hold files that are saved nowhere else. */
      leftFolders?: string[];
    }
  | { ok: false; error: string };

export type ForkCreateResult =
  { ok: true; record: ForkRecord } | { ok: false; error: string };
export const ForkCreateResultSchema = z.union([
  z.object({ ok: z.literal(true), record: ForkRecordSchema }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);

export const ForkFileSchema = z.object({
  path: z.string(),
  abs: z.string(),
  added: z.number(),
  removed: z.number(),
  kind: z.enum(['added', 'modified', 'deleted']),
  outside: z.boolean().optional(),
});
export const ForkSideSchema = z.object({
  sessionId: z.string(),
  title: z.string(),
  cwd: z.string(),
  status: z.enum(['active', 'kept', 'discarded', 'source']),
  summary: z.string(),
  files: z.array(ForkFileSchema),
  added: z.number(),
  removed: z.number(),
  baseNote: z.string().optional(),
  fileCount: z.number().optional(),
  ignored: z.array(z.string()).optional(),
  ignoredCount: z.number().optional(),
  gone: z.boolean().optional(),
});
export const ForkCompareSchema = z.object({
  a: ForkSideSchema,
  b: ForkSideSchema,
  baseCommit: z.string(),
  changedPaths: z.number().optional(),
  keep: z.object({ a: z.number(), b: z.number() }).optional(),
  keepDeletes: z.object({ a: z.number(), b: z.number() }).optional(),
});
export const ForkDiffSchema = z.object({
  text: z.string(),
  truncated: z.boolean(),
});
export const ForkKeepResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    recoveryRef: z.string(),
    written: z.array(z.string()),
    deleted: z.array(z.string()),
    skipped: z.array(
      z.object({
        path: z.string(),
        reason: z.enum([
          'nested-repo',
          'directory-in-the-way',
          'file-in-the-way',
          'symlink-in-path',
        ]),
      }),
    ),
    skippedCount: z.number().optional(),
    leftFolders: z.array(z.string()).optional(),
  }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);
