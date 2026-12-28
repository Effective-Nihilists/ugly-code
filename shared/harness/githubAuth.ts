import { z } from 'zod';

export const GithubLogin = z
  .string()
  .regex(/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,99}$/);
export const GithubManagement = z
  .object({ op: z.enum(['switch', 'logout', 'setup-git']), login: GithubLogin })
  .strict();
export type GithubCommand = z.infer<typeof GithubManagement>;
export function accountArgs(action: GithubCommand) {
  return [
    'auth',
    action.op,
    '--hostname',
    'github.com',
    ...(action.op === 'setup-git' ? [] : ['--user', action.login]),
  ];
}
export const GithubAuthRequest = z.union([
  GithubManagement,
  z.object({ op: z.literal('status') }).strict(),
  z.object({ op: z.enum(['start', 'poll', 'cancel']), id: z.uuid() }).strict(),
]);
export const GithubAuthReply = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('connected'),
    login: GithubLogin,
    accounts: z.array(GithubLogin).optional(),
    managed: z.boolean().optional(),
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
