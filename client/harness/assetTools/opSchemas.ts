// Local, non-strict schemas for the ugly.bot ops the asset tools call (extra keys are
// fine). costUsd is optional everywhere: until an op reports what it charged, the
// spend entry is the fixed price, marked estimated.
import { z } from 'zod';

/** imageGen: `{ type: 'base64', base64, mime?, width, height }` (ugly-bot ai.ts). */
export const ImageResultSchema = z.object({
  base64: z.string().min(1),
  mime: z.string().optional(),
  width: z.number(),
  height: z.number(),
  costUsd: z.number().nonnegative().optional(),
});
export type ImageResult = z.infer<typeof ImageResultSchema>;

/** imageGenQuote / meshQuote: what the user would pay; exact false means an upper bound. */
export const QuoteSchema = z.object({
  userCostUsd: z.number().nonnegative(),
  exact: z.boolean(),
});
export type Quote = z.infer<typeof QuoteSchema>;

/** meshyTextTo3d: resumable. `pending` means no model yet and nothing billed; costUsd rides the delivery. */
export const MeshyResultSchema = z.object({
  taskId: z.string(),
  glbUrl: z.string().optional(),
  pending: z.boolean().optional(),
  progress: z.number().optional(),
  stage: z.string().optional(),
  previewId: z.string().optional(),
  refineId: z.string().optional(),
  costUsd: z.number().nonnegative().optional(),
});
