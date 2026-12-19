// `history` call of the harness-index task: rebuild the chat of a transcript the
// page cannot run (a watch-only session), using the same reducer as the live path.
import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import { IndexHistoryPayloadSchema } from '../../../shared/harness/schemas';
import type { ChatItem } from '../../../shared/harness/types';
import { itemsFromHistory } from '../claude/adapter';

export type HistoryReply = { items: ChatItem[]; turn: number } | { error: string };

export async function readHistory(
  getMessages: (sessionId: string, cwd: string) => Promise<SessionMessage[]>,
  payload: unknown,
): Promise<HistoryReply> {
  const p = IndexHistoryPayloadSchema.safeParse(payload);
  if (!p.success) return { error: `bad history payload: ${p.error.message}` };
  try {
    const msgs = await getMessages(p.data.sessionId, p.data.cwd);
    return itemsFromHistory(msgs, p.data.cwd);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}
