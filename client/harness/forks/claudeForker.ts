// Claude's ConversationForker: copies the transcript through a turn with the SDK.
import {
  forkSession,
  getSessionMessages,
} from '@anthropic-ai/claude-agent-sdk';
import type { ConversationForker } from '../../../shared/harness/forks';
import { lastUuidOfTurn } from '../claude/adapter';

export const claudeForker: ConversationForker = {
  harness: 'claude',
  async fork({ sourceSessionId, sourceCwd, turn, title }) {
    // Turn 0: nothing to copy; the proxy starts this id with resume: false.
    if (turn === 0) return { sessionId: crypto.randomUUID() };
    const msgs = await getSessionMessages(sourceSessionId, { dir: sourceCwd });
    const upToMessageId = lastUuidOfTurn(msgs, turn);
    if (upToMessageId === null) throw new Error(`Turn ${turn} not found`);
    const r = await forkSession(sourceSessionId, {
      dir: sourceCwd,
      upToMessageId,
      title,
    });
    return { sessionId: r.sessionId };
  },
};
