import { z } from 'zod';

export const GithubAuthRequest = z.union([
  z.object({ op: z.literal('status') }).strict(),
  z.object({ op: z.enum(['start', 'poll', 'cancel']), id: z.uuid() }).strict(),
]);
export const GithubAuthReply = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('connected'),
    login: z.string().regex(/^[\w-]{1,100}$/),
  }),
  z.object({ state: z.literal('disconnected') }),
  z.object({
    state: z.literal('pending'),
    code: z
      .string()
      .regex(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/)
      .optional(),
  }),
  z.object({ state: z.literal('error'), message: z.string() }),
]);
export type GithubAuthAction = z.infer<typeof GithubAuthRequest>;
export type GithubAuthState = z.infer<typeof GithubAuthReply>;
