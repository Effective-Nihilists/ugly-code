import { z } from 'zod';
import type { ChatItem } from './types';

export const commandPattern = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/;
export const FeedbackDraft = z.strictObject({
  type: z.enum(['bug', 'design', 'feature']),
  title: z.string().trim().min(1).max(120),
  description: z
    .string()
    .trim()
    .min(1)
    .max(1800)
    .describe(
      'Public details and expected behavior. Omit credentials, personal data and private project details.',
    ),
  requestedCli: z
    .string()
    .regex(commandPattern)
    .optional()
    .describe(
      'Only for a missing CLI request. Executable name without paths or arguments.',
    ),
});
export type FeedbackData = z.infer<typeof FeedbackDraft>;

export function feedbackOf(item: ChatItem): FeedbackData | null {
  if (item.kind !== 'tool' || item.status !== 'done' || item.stopped)
    return null;
  if (item.name === 'mcp__ugly_files__feedback') {
    const result = FeedbackDraft.safeParse(item.input);
    return result.success ? result.data : null;
  }
  // Preserve actionable drafts in conversations from before the generic tool.
  if (item.name !== 'mcp__ugly_files__cli_request') return null;
  const old = z
    .strictObject({
      command: z.string().regex(commandPattern),
      reason: z.string().trim().min(1).max(500),
    })
    .safeParse(item.input);
  if (!old.success) return null;
  return {
    type: 'feature',
    title: 'Add ' + old.data.command + ' to Studio CLI tools',
    description: old.data.reason,
    requestedCli: old.data.command,
  };
}

export function feedbackMessage(draft: FeedbackData) {
  return [
    draft.title,
    draft.description,
    ...(draft.requestedCli ? ['Requested CLI: ' + draft.requestedCli] : []),
  ].join('\n\n');
}
