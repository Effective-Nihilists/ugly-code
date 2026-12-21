// Codex's ConversationForker (codex spec ruling 1): a short-lived
// `codex app-server` copies the thread through a turn with `thread/fork`.
// Runs in the harness-index Studio task; the CLI comes from Studio by its
// absolute path only (never a bare name, never installed from here).
//
// Turn numbering: our turn n is the n-th turn (index n - 1) of the thread's
// turns in order (the order of `thread/read { includeTurns: true }`). The
// Codex session proxy numbers turns the same way. The ids come from
// `thread/turns/list` (ascending, items not loaded): a full thread/read of a
// long thread is one JSON line of hundreds of MB (648 MB for an 830-turn
// thread here), and Codex deprecates it for paginated threads.
//
// Ruling (turn 0): Codex cannot start a thread under an id we choose, and an
// empty fork has nothing to copy, so a Codex fork starts from a finished turn.
// forkTurnAllowed('codex', 0) is false so the UI never offers it; the forker
// refuses it too. Cost if wrong: "fork from before the first prompt" is a new
// Codex session in the fork's worktree, which the user can start by hand.
import { z } from 'zod';
import { CODEX_FORK_NEEDS_A_TURN } from '../../../shared/harness/forks';
import type { ConversationForker } from '../../../shared/harness/forks';
import { isAbsoluteCliPath } from '../../../shared/harness/cliPath';
import { detectCodexCli } from '../../studio/agent/codexCliDetect';
import { startAppServer, type AppServer } from '../codex/appServer';
import { ThreadForkResultSchema } from '../codex/protocol';
import { envWithoutSecrets } from '../proxy/envSecret';

export { CODEX_FORK_NEEDS_A_TURN } from '../../../shared/harness/forks';

/** Turns per thread/turns/list page. */
export const TURN_PAGE = 200;
/** thread/fork copies the rollout; a long thread takes a while. */
const FORK_TIMEOUT_MS = 5 * 60_000;

const TurnsPageSchema = z.object({
  data: z.array(z.object({ id: z.string(), status: z.string() })),
  nextCursor: z.string().nullish(),
});

/** The n-th turn (1-based) of the thread, or null when it has fewer. */
async function nthTurn(
  server: AppServer,
  threadId: string,
  n: number,
): Promise<{ id: string; status: string } | null> {
  let seen = 0;
  let cursor: string | null = null;
  for (;;) {
    const page: z.output<typeof TurnsPageSchema> = await server.call(
      'thread/turns/list',
      {
        threadId,
        cursor,
        limit: TURN_PAGE,
        sortDirection: 'asc',
        itemsView: 'notLoaded',
      },
      TurnsPageSchema,
    );
    const hit = page.data.at(n - 1 - seen);
    if (hit !== undefined) return hit;
    seen += page.data.length;
    cursor = page.nextCursor ?? null;
    if (cursor === null || page.data.length === 0) return null;
  }
}

export const CODEX_FORK_NOT_INSTALLED =
  'Codex is not installed. Open a Codex session once to install it, then fork again.';

export interface CodexForkerDeps {
  /** The Codex CLI by its absolute path; null when Studio knows of none. */
  findCli: () => Promise<string | null>;
  start: (o: { bin: string; cwd: string; env: NodeJS.ProcessEnv }) => AppServer;
  env: () => NodeJS.ProcessEnv;
}

export function createCodexForker(deps: CodexForkerDeps): ConversationForker {
  return {
    harness: 'codex',
    async fork({ sourceSessionId, sourceCwd, turn, title, newCwd }) {
      if (turn < 1) throw new Error(CODEX_FORK_NEEDS_A_TURN);
      const bin = await deps.findCli();
      if (bin === null || !isAbsoluteCliPath(bin))
        throw new Error(CODEX_FORK_NOT_INSTALLED);
      const server = deps.start({ bin, cwd: sourceCwd, env: deps.env() });
      try {
        await server.initialize();
        const target = await nthTurn(server, sourceSessionId, turn);
        if (target === null) throw new Error(`Turn ${turn} not found`);
        if (target.status === 'inProgress')
          throw new Error(`Turn ${turn} is still running`);
        const forked = await server.call(
          'thread/fork',
          {
            threadId: sourceSessionId,
            lastTurnId: target.id,
            cwd: newCwd,
            excludeTurns: true,
          },
          ThreadForkResultSchema,
          { timeoutMs: FORK_TIMEOUT_MS },
        );
        const sessionId = forked.thread.id;
        // The name is a nicety: a fork that could not be renamed is still a fork.
        await server
          .call(
            'thread/name/set',
            { threadId: sessionId, name: title },
            z.unknown(),
          )
          .catch((e: unknown) => {
            console.warn('codexForker: thread/name/set failed', e);
          });
        return { sessionId };
      } finally {
        await server.close().catch(() => undefined);
      }
    },
  };
}

export const codexForker: ConversationForker = createCodexForker({
  findCli: detectCodexCli,
  start: (o) => startAppServer(o),
  // The index task keeps the user's session token; Codex (and all it runs) must not get it.
  env: () => envWithoutSecrets(process.env),
});
