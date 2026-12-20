// Payloads and replies of the index task's narrow @ai comment writes.
import { z } from 'zod';
import { AI_OPENERS } from './aiComments';

const Abs = z.string().min(1);

export const AiInsertRequestSchema = z.object({
  cwd: Abs,
  path: Abs,
  beforeLine: z.number().int().min(1),
  expectLine: z.string(),
  text: z.string().min(1).max(4000),
  rangeLines: z.number().int().optional(),
  removedQuote: z.string().optional(),
  /** Only for a file whose comment style is unknown. */
  opener: z.enum(AI_OPENERS).optional(),
});
export type AiInsertRequest = z.infer<typeof AiInsertRequestSchema>;

export const AiEditRequestSchema = z.object({
  cwd: Abs,
  path: Abs,
  line: z.number().int().min(1),
  rawLines: z.array(z.string()).max(20),
  text: z.string().min(1).max(4000),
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
  body: z.string(),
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
