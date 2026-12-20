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
  z.object({ ok: z.literal(true), text: z.string(), mtime: z.number() }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);
export type AiReadFileResult = z.infer<typeof AiReadFileResultSchema>;
