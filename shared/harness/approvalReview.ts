import { z } from 'zod';
import { PendingApprovalSchema } from './schemas';
import type { PendingApproval } from './types';

// Even JSON escape sequences (six bytes per character) fit the 90 KiB relay.
export const partSize = 12000;
export const maxReview = 4 * 1024 * 1024;
export const ApprovalRequest = z.object({
  approvalId: z.string().min(1).max(200),
  askedAt: z.number(),
  token: z.uuid().optional(),
});
export const ApprovalPart = z.object({
  text: z.string().min(1).max(partSize),
  done: z.boolean(),
  token: z.uuid(),
});
export async function readApproval(
  preview: Pick<PendingApproval, 'id' | 'askedAt' | 'toolName'>,
  signal: AbortSignal,
  read: (
    p: z.infer<typeof ApprovalRequest>,
  ) => Promise<z.infer<typeof ApprovalPart>>,
) {
  let token: string | undefined;
  let json = '';
  for (;;) {
    signal.throwIfAborted();
    const part = await read({
      approvalId: preview.id,
      askedAt: preview.askedAt,
      token,
    });
    signal.throwIfAborted();
    json += part.text;
    if (json.length > maxReview)
      throw new Error('Request too large. Review on the computer.');
    token = part.token;
    if (!part.done) continue;
    const approval = PendingApprovalSchema.parse(JSON.parse(json));
    if (
      approval.incomplete ||
      approval.id !== preview.id ||
      approval.askedAt !== preview.askedAt ||
      approval.toolName !== preview.toolName
    )
      throw new Error('The permission request changed.');
    return { approval: { ...approval, canAlwaysAllow: false }, token };
  }
}
