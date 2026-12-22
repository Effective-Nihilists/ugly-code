import { z } from 'zod';

const id = z.string().regex(/^[\w-]{1,96}$/);
const sdp = z.string().min(1).max(100000);
export const LiveAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('voice'), sdp, key: z.uuid() }),
  z.object({ action: z.literal('stop'), key: z.uuid() }),
  z.object({
    action: z.literal('attach'),
    environmentId: id,
    cwd: z
      .string()
      .regex(/^\/[^\p{Cc}]*$/u)
      .max(4096),
    endpoint: z
      .url()
      .max(2048)
      .refine((value) => {
        const url = URL.parse(value);
        return (
          url?.protocol === 'wss:' &&
          !url.username &&
          !url.password &&
          !url.search &&
          !url.hash
        );
      })
      .optional(),
  }),
]);
export type LiveAction = z.infer<typeof LiveAction>;
export const LiveReply = z.object({ sdp: sdp.optional() });
export type LiveReply = z.infer<typeof LiveReply>;

export function parseEnvironment(command: string) {
  const [, environmentId, endpoint, cwd] =
    /^\/environment\s+(\S+)\s+(?:(wss:\/\/\S+)\s+)?(\/.+)$/.exec(command) ?? [];
  const parsed = LiveAction.safeParse({
    action: 'attach',
    environmentId,
    endpoint,
    cwd,
  });
  if (!parsed.success || parsed.data.action !== 'attach')
    throw new Error(
      'Use /environment name [wss://executor] /absolute/path during a running turn. Use a trusted endpoint without credentials or query parameters.',
    );
  return parsed.data;
}
