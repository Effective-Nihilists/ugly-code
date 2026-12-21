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
}

/** What a session row says about being a fork. */
export const SessionForkSchema = z.object({
  sourceSessionId: z.string(),
  rootSessionId: z.string(),
  status: ForkStatusSchema,
  sourceTitle: z.string().optional(),
  /** When the fork was made: activity after it is the fork's own. */
  createdAt: z.number().optional(),
});
export interface SessionFork {
  sourceSessionId: string;
  rootSessionId: string;
  status: ForkStatus;
  sourceTitle?: string;
  createdAt?: number;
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
}
export interface ForkCompare {
  a: ForkSide;
  b: ForkSide;
  baseCommit: string;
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
    }
  | { ok: false; error: string };

export const ForkFileSchema = z.object({
  path: z.string(),
  abs: z.string(),
  added: z.number(),
  removed: z.number(),
  kind: z.enum(['added', 'modified', 'deleted']),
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
});
export const ForkCompareSchema = z.object({
  a: ForkSideSchema,
  b: ForkSideSchema,
  baseCommit: z.string(),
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
  }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);
