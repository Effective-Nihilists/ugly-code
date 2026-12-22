import { z } from 'zod';
const name = z
  .string()
  .max(160)
  .regex(/^[\w-]+\/[\w.-]+$/)
  .refine((n) => !['.', '..'].includes(n.split('/')[1]));
export const GitSearchRequest = z.object({
  query: z
    .string()
    .trim()
    .max(160)
    .regex(/^(?:[\w-]+\/)?[\w.-]*$/),
});
export const GitSearchReply = z.union([
  z.object({
    items: z.array(z.object({ name, private: z.boolean() })).max(30),
  }),
  z.object({ error: z.string() }),
]);
export type GitSearchResult = z.infer<typeof GitSearchReply>;
