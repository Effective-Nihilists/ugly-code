import type {
  ChatItem,
  PendingApproval,
  ProxyState,
} from '../../../shared/harness/types';
import { scrub } from '../../../shared/harness/richOutput';

// Status polling must not attach a viewer, read tool output or revive idle agents.
export function updatePreview(
  state: ProxyState,
  items: Iterable<ChatItem>,
  pending?: PendingApproval,
): string | undefined {
  const line = (text: string) =>
    scrub(text.slice(0, 512)).replace(/\s+/g, ' ').trim().slice(0, 140) ||
    undefined;
  if (pending) {
    if (pending.choice) return line(pending.choice.title);
    const questions = pending.input.questions;
    if (Array.isArray(questions)) {
      const first: unknown = questions[0];
      if (
        first &&
        typeof first === 'object' &&
        'question' in first &&
        typeof first.question === 'string'
      )
        return line(first.question);
    }
    return line(`Review the request to use ${pending.toolName}.`);
  }
  if (state !== 'idle') return undefined;
  let reply: string | undefined;
  for (const item of items) {
    if (item.kind === 'user') reply = undefined;
    if (item.kind === 'assistant' && item.text) reply = item.text;
  }
  return reply ? line(reply) : undefined;
}
