import { z } from 'zod';
import type { ChatItem } from './types';

export const commandPattern = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/;
export const CliRequest = z.strictObject({
  command: z
    .string()
    .regex(commandPattern)
    .describe('Executable name only, without arguments or a path.'),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .describe(
      'Brief public use case. Omit private data, project details and credentials.',
    ),
});
export type CliRequestData = z.infer<typeof CliRequest>;

export function cliRequestOf(item: ChatItem) {
  if (
    item.kind !== 'tool' ||
    item.name !== 'mcp__ugly_files__cli_request' ||
    item.status !== 'done' ||
    item.stopped
  )
    return null;
  const result = CliRequest.safeParse(item.input);
  return result.success ? result.data : null;
}
