// A Claude session's messages. A fork started from nothing keeps its transcript in
// its worktree's project folder: once Keep moved the session to the main folder,
// that folder finds nothing, so the id is looked up in every project.
import {
  getSessionMessages,
  type SessionMessage,
} from '@anthropic-ai/claude-agent-sdk';

export async function sessionHistory(
  sessionId: string,
  dir: string,
  load: (
    id: string,
    o?: { dir?: string },
  ) => Promise<SessionMessage[]> = getSessionMessages,
): Promise<SessionMessage[]> {
  const own = await load(sessionId, { dir });
  return own.length > 0 ? own : load(sessionId);
}
