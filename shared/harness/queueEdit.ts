import { z } from 'zod';
export const QueueEdit = z.object({
  index: z.number().int().nonnegative(),
  expected: z.array(z.string()),
  change: z.union([
    z.object({ move: z.enum(['up', 'down']) }),
    z.object({ text: z.string().trim().min(1).max(40000) }),
    z.object({ remove: z.literal(true) }),
  ]),
});
export type QueueEdit = z.infer<typeof QueueEdit>;
