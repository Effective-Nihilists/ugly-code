// `history` call of the harness-index task: rebuild the chat of a transcript the
// page cannot run (a watch-only session), using the same reducer as the live path.
// A poll that sends the last stamp (size + mtime) gets `unchanged` without a re-parse.
import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import { IndexHistoryPayloadSchema } from '../../../shared/harness/schemas';
import type { ChatItem } from '../../../shared/harness/types';
import { itemsFromHistory } from '../claude/adapter';

export interface HistoryStamp {
  size: number;
  mtimeMs: number;
}

export type HistoryReply =
  | { items: ChatItem[]; turn: number; stamp?: HistoryStamp }
  | { unchanged: true }
  | { error: string };

export async function readHistory(
  getMessages: (sessionId: string, cwd: string) => Promise<SessionMessage[]>,
  payload: unknown,
  stampOf: (sessionId: string, cwd: string) => Promise<HistoryStamp | null> = () => Promise.resolve(null),
): Promise<HistoryReply> {
  const p = IndexHistoryPayloadSchema.safeParse(payload);
  if (!p.success) return { error: `bad history payload: ${p.error.message}` };
  try {
    const { sessionId, cwd, since } = p.data;
    const stamp = await stampOf(sessionId, cwd).catch(() => null);
    if (stamp !== null && stamp.size === since?.size && stamp.mtimeMs === since.mtimeMs) {
      return { unchanged: true };
    }
    const msgs = await getMessages(sessionId, cwd);
    return { ...itemsFromHistory(msgs, cwd), ...(stamp !== null ? { stamp } : {}) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}
