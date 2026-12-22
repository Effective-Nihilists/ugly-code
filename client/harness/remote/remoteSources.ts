// The phone's sources for the shared harness views: the New session picker, Changes
// and Code read the user's computer over the relay. The computer resolves every
// path against the session's own folder, so the phone only names what it saw.
import { z } from 'zod';
import {
  ReviewReply,
  type ReviewQuery,
  type ReviewResult,
} from '../../../shared/harness/codeReview';
import {
  FindReposReplySchema,
  ListDirReplySchema,
  PickerStartReplySchema,
} from '../../../shared/harness/folderSchemas';
import {
  CodeFileResultSchema,
  CommitResultSchema,
  NewSessionResultSchema,
  TreeEntrySchema,
} from '../../../shared/harness/remote';
import {
  ChangesCommitsReplySchema,
  ChangesDiffReplySchema,
  ChangesTurnsReplySchema,
  SessionReposReplySchema,
  SessionWorkReplySchema,
} from '../../../shared/harness/schemas';
import type { HarnessKind } from '../../../shared/harness/types';
import type { ChangesSource, FileSource, FolderSource } from '../ui/sources';
import { LostReply, NOT_CONNECTED, type PageRelay } from './remoteClient';

export const MALFORMED_REPLY = 'Your computer sent a malformed reply.';
/** Starting an agent in a new folder can take a while on the computer (Codex also
 *  waits up to 20 s for its thread id). */
const NEW_SESSION_TIMEOUT_MS = 40_000;
/** The relay's limit on the paths one `repos` call carries. */
const MAX_REPO_PATHS = 5000;

/** One relay call whose reply is checked against `schema`. */
export async function callParsed<S extends z.ZodType>(
  relay: PageRelay,
  computerId: string,
  method: string,
  o: {
    direct?: boolean;
    targetRun?: string;
    sessionId?: string;
    payload?: unknown;
    timeoutMs?: number;
  },
  schema: S,
): Promise<z.infer<S>> {
  const raw = await relay.call(computerId, method, o, z.unknown());
  const r = schema.safeParse(raw);
  if (!r.success) throw new Error(MALFORMED_REPLY);
  return r.data;
}

/** A desktop reply that can carry `{ error }` instead of a result. */
function orThrow<T>(r: T | { error: string }): T {
  if (typeof r === 'object' && r !== null && 'error' in r)
    throw new Error(r.error);
  return r;
}

export function remoteFolderSource(
  relay: PageRelay,
  computerId: string,
): FolderSource {
  const call = <S extends z.ZodType>(
    method: string,
    schema: S,
    payload?: unknown,
  ) =>
    callParsed(
      relay,
      computerId,
      method,
      payload !== undefined ? { payload } : {},
      schema,
    );
  return {
    pickerStart: () => call('pickerStart', PickerStartReplySchema),
    listDir: async (path) =>
      orThrow(await call('listDir', ListDirReplySchema, { path })),
    findRepos: (refresh) =>
      call('findRepos', FindReposReplySchema, { refresh: refresh === true }),
    // The computer remembers the folder when the session starts there.
    setLastFolder: () => Promise.resolve(),
  };
}

/** Start `harness` (absent: Claude) in `cwd` on the computer; resolves to the new
 *  session's id (a Codex session's thread id) and the agent the computer started. */
export async function startNewRemoteSession(
  relay: PageRelay,
  computerId: string,
  cwd: string,
  harness: HarnessKind = 'claude',
): Promise<{ sessionId: string; harness: HarnessKind }> {
  const r = await callParsed(
    relay,
    computerId,
    'newSession',
    {
      payload: harness === 'codex' ? { cwd, harness } : { cwd },
      timeoutMs: NEW_SESSION_TIMEOUT_MS,
    },
    NewSessionResultSchema,
  );
  return { sessionId: r.sessionId, harness: r.harness ?? 'claude' };
}

function sessionCaller(
  relay: PageRelay,
  computerId: string,
  sessionId: string,
) {
  return <S extends z.ZodType>(method: string, schema: S, payload?: unknown) =>
    callParsed(
      relay,
      computerId,
      method,
      { sessionId, ...(payload !== undefined ? { payload } : {}) },
      schema,
    );
}

export function remoteReviewQuery(
  relay: PageRelay,
  computerId: string,
  sessionId: string,
) {
  const call = sessionCaller(relay, computerId, sessionId);
  return async function queryReview<Q extends ReviewQuery>(
    query: Q,
  ): Promise<Extract<ReviewResult, { kind: Q['kind'] }>> {
    const payload = query.kind === 'projects' ? { kind: 'projects' } : query;
    let text = '';
    for (;;) {
      const raw = await call(
        'codeReview',
        z.unknown(),
        text ? { ...payload, offset: text.length } : payload,
      );
      const result = ReviewReply.parse(raw);
      if (result.kind === 'error') throw new Error(result.error);
      if (result.kind !== query.kind) throw new Error(MALFORMED_REPLY);
      if (result.kind === 'blob') {
        text += result.text;
        if (text.length > 2 * 1024 * 1024) throw new Error(MALFORMED_REPLY);
        if (z.object({ more: z.literal(true) }).safeParse(raw).success) {
          if (!result.text) throw new Error(MALFORMED_REPLY);
          continue;
        }
        result.text = text;
      }
      return result as Extract<ReviewResult, { kind: Q['kind'] }>;
    }
  };
}

/** `cwd` is the repo root the view shows; the computer checks it belongs to the session. */
export function remoteChangesSource(
  relay: PageRelay,
  computerId: string,
  sessionId: string,
): ChangesSource {
  const call = sessionCaller(relay, computerId, sessionId);
  return {
    turns: async () => orThrow(await call('turns', ChangesTurnsReplySchema)),
    diff: async (cwd, scope) => {
      const r = orThrow(
        await call('diff', ChangesDiffReplySchema, { root: cwd, scope }),
      );
      return {
        diff: r.diff,
        truncated: r.truncated === true,
        committed: r.committed ?? [],
      };
    },
    commits: async (cwd) =>
      orThrow(await call('commits', ChangesCommitsReplySchema, { root: cwd })),
    // Only the paths the phone saw; the computer drops any outside the session.
    repos: async (_cwd, paths) =>
      orThrow(
        await call('repos', SessionReposReplySchema, {
          paths: paths.slice(0, MAX_REPO_PATHS),
        }),
      ),
    // A refusal (Claude is running, a foreign repo) is shown in the commit dialog.
    commit: (cwd, paths, message) =>
      call('commit', CommitResultSchema, { root: cwd, paths, message }).catch(
        (e: unknown) => ({
          ok: false,
          out: e instanceof Error ? e.message : String(e),
        }),
      ),
  };
}

/** What the session changed, read on its computer (one that is not updated yet refuses). */
export function readRemoteSessionWork(
  relay: PageRelay,
  computerId: string,
  sessionId: string,
): Promise<z.infer<typeof SessionWorkReplySchema>> {
  return callParsed(
    relay,
    computerId,
    'sessionWork',
    { sessionId },
    SessionWorkReplySchema,
  );
}

/** The computer keeps `tree` inside the session's folder, so `root` is not sent. */
export function remoteFileSource(
  relay: PageRelay,
  computerId: string,
  sessionId: string,
): FileSource {
  const call = sessionCaller(relay, computerId, sessionId);
  return {
    async tree(dir) {
      const read = () => call('tree', z.array(TreeEntrySchema), { dir });
      try {
        return await read();
      } catch (error) {
        // The link may be restarting. Retry only the idempotent directory read.
        if (
          !(error instanceof LostReply) &&
          !(error instanceof Error && error.message === NOT_CONNECTED)
        )
          throw error;
        await new Promise((resolve) => setTimeout(resolve, 1500));
        return read();
      }
    },
    read: (path) => call('readFile', CodeFileResultSchema, { path }),
  };
}
