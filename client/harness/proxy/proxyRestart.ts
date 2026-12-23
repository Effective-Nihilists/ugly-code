import type { ProxyTaskParams } from '../../../shared/harness/schemas';

/** A new Codex session uses a page id until the agent assigns a thread.
 * Keep the page id as the host's checkpoint key, even after restoring it. */
export function restartTarget(params: ProxyTaskParams, saved?: string) {
  if (params.harness === 'codex' && !params.resume) {
    if (saved) return { sessionId: saved, resume: true };
    if (params.upgrading)
      throw new Error(
        'Codex thread checkpoint unavailable. Reopen the saved session.',
      );
  }
  return {
    sessionId: params.sessionId,
    resume: params.resume || !!params.upgrading,
  };
}
