// Payloads and replies of the index task's narrow @ai comment writes.
import { z } from 'zod';
import { AI_OPENERS } from './aiComments';

const Abs = z.string().min(1);

/** C0 controls other than tab and newline, DEL, NEL and the Unicode line/paragraph separators. */
function hasLineBreaker(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (
      (c < 0x20 && c !== 0x09 && c !== 0x0a) ||
      c === 0x7f ||
      c === 0x85 ||
      c === 0x2028 ||
      c === 0x2029
    ) {
      return true;
    }
  }
  return false;
}

/** Comment text: CRLF becomes LF, then any other line terminator or control is refused,
 *  because the language would read what follows it as code. */
function commentText(min: number, max: number) {
  return z
    .string()
    .transform((s) => s.replace(/\r\n/g, '\n'))
    .pipe(
      z
        .string()
        .min(min)
        .max(max)
        .refine(
          (s) => !hasLineBreaker(s),
          'Control characters are not allowed',
        ),
    );
}

export const AiInsertRequestSchema = z.object({
  cwd: Abs,
  path: Abs,
  beforeLine: z.number().int().min(1),
  expectLine: z.string(),
  text: commentText(1, 4000),
  rangeLines: z.number().int().optional(),
  removedQuote: commentText(0, 4000).optional(),
  /** Only for a file whose comment style is unknown. */
  opener: z.enum(AI_OPENERS).optional(),
});
export type AiInsertRequest = z.infer<typeof AiInsertRequestSchema>;

export const AiEditRequestSchema = z.object({
  cwd: Abs,
  path: Abs,
  line: z.number().int().min(1),
  rawLines: z.array(z.string()).max(20),
  text: commentText(1, 4000),
});
export type AiEditRequest = z.infer<typeof AiEditRequestSchema>;

export const AiRemoveRequestSchema = z.object({
  cwd: Abs,
  path: Abs,
  line: z.number().int().min(1),
  rawLines: z.array(z.string()).max(20),
});
export type AiRemoveRequest = z.infer<typeof AiRemoveRequestSchema>;

export const AiNoteRequestSchema = z.object({
  path: Abs,
  body: commentText(0, 4000),
});
export type AiNoteRequest = z.infer<typeof AiNoteRequestSchema>;

export const AiReadFileRequestSchema = z.object({
  cwd: Abs,
  path: Abs,
  maxBytes: z.number().int().min(1).max(262144),
});
export type AiReadFileRequest = z.infer<typeof AiReadFileRequestSchema>;

export const AiWriteResultSchema = z.union([
  z.object({ ok: z.literal(true), line: z.number() }),
  z.object({
    ok: z.literal(false),
    error: z.string(),
    askInChat: z.literal(true).optional(),
  }),
]);
export type AiWriteResult = z.infer<typeof AiWriteResultSchema>;

export const AiReadFileResultSchema = z.union([
  z.object({
    ok: z.literal(true),
    text: z.string(),
    mtime: z.number(),
    /** Phone only: the text was cut at the relay's size limit. */
    truncated: z.literal(true).optional(),
  }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);
export type AiReadFileResult = z.infer<typeof AiReadFileResultSchema>;

// ---- The scan: every open @ai comment in the session's repos, with who wrote it ----

export const AiScanRequestSchema = z.object({
  cwd: Abs,
  sessionId: z.string().min(1),
  /** Files the session wrote through tool calls; decides "by the agent" only where there are no turn snapshots. */
  agentPaths: z.array(z.string()).max(5000),
  /** The host could not learn the session's agent paths (the phone, a session it cannot
   *  read): where they would decide, every comment counts as the agent's (fail closed). */
  agentPathsUnknown: z.literal(true).optional(),
  /** Files each turn wrote through tool calls. In a repo with turn snapshots, a turn
   *  with no snapshot (it timed out) is credited by its own written files instead. */
  turnPaths: z
    .array(
      z.object({
        turn: z.number().int().nonnegative(),
        paths: z.array(z.string()).max(5000),
      }),
    )
    .max(5000)
    .optional(),
});
export type AiScanRequest = z.infer<typeof AiScanRequestSchema>;

/** `at` is the commit's author time in milliseconds. */
export const AiOriginSchema = z.union([
  z.object({ kind: z.literal('uncommitted') }),
  z.object({
    kind: z.literal('committed'),
    author: z.string(),
    at: z.number(),
    mine: z.boolean(),
  }),
]);
export type AiOrigin = z.infer<typeof AiOriginSchema>;

export const AiCommentSchema = z.object({
  absPath: z.string(),
  repo: z.string(),
  relPath: z.string(),
  line: z.number().int(),
  endLine: z.number().int(),
  opener: z.enum(AI_OPENERS),
  body: z.string(),
  rawLines: z.array(z.string()),
  origin: AiOriginSchema,
  byAgent: z.boolean(),
  insertedHere: z.boolean(),
  inSessionChange: z.boolean(),
  /** Phone only: body or raw lines were cut to fit a frame, so edit and remove are not offered. */
  clipped: z.boolean().optional(),
  /** Code before the opener (it may sit in a string) or a file that cannot hold comments:
   *  found and sent, but never edited or removed by ugly-code (the user edits the file). */
  noEdit: z.boolean().optional(),
});
export type AiComment = z.infer<typeof AiCommentSchema>;

export const AiScanSchema = z.object({
  comments: z.array(AiCommentSchema),
  truncated: z.boolean(),
  timedOut: z.boolean(),
  scannedAt: z.number(),
  errors: z.array(z.string()),
});
export type AiScan = z.infer<typeof AiScanSchema>;

/** Starts ticked in the send sheet: ugly-code inserted it, or it is the user's and not the agent's. */
export function defaultTicked(c: AiComment): boolean {
  return (
    c.insertedHere ||
    ((c.origin.kind === 'uncommitted' || c.origin.mine) && !c.byAgent)
  );
}

function plural(n: number, unit: string): string {
  return `${n} ${unit}${n === 1 ? '' : 's'} ago`;
}

function ageLabel(at: number, now: number): string {
  const s = Math.max(0, Math.floor((now - at) / 1000));
  if (s < 60) return 'just now';
  const min = Math.floor(s / 60);
  if (min < 60) return plural(min, 'minute');
  const h = Math.floor(min / 60);
  if (h < 24) return plural(h, 'hour');
  const d = Math.floor(h / 24);
  if (d < 30) return plural(d, 'day');
  if (d < 365) return plural(Math.floor(d / 30), 'month');
  return plural(Math.floor(d / 365), 'year');
}

/** The muted origin line under a comment in the tray and the send sheet. */
export function originLabel(c: AiComment, now: number): string {
  if (c.insertedHere || (c.origin.kind === 'uncommitted' && !c.byAgent))
    return 'yours, not committed';
  if (c.byAgent) return 'Added by the agent';
  if (c.origin.kind === 'uncommitted') return 'yours, not committed';
  const age = ageLabel(c.origin.at, now);
  return c.origin.mine
    ? `committed by you, ${age}`
    : `committed by ${c.origin.author}, ${age}`;
}
