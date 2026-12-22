import { z } from 'zod';

export const GitOperation = z.object({
  op: z.literal('operate'),
  path: z.string().startsWith('/').max(4096),
  head: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64}|unborn)$/),
  branch: z.string().min(1).max(1024),
  operation: z.enum(['create', 'switch', 'fetch', 'pull', 'push', 'commit']),
  target: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[^-\s]\S*$/)
    .refine((name) => !name.includes('\0'))
    .optional(),
  remote: z.string().min(1).max(255).optional(),
  message: z.string().trim().min(1).max(8000).optional(),
  paths: z.array(z.string().min(1).max(4096)).min(1).max(200).optional(),
});
export type GitOperation = z.infer<typeof GitOperation>;
