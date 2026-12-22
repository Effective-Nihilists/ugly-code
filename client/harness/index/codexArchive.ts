import { homedir } from 'node:os';
import { z } from 'zod';
import type {
  ArchiveRequest,
  ArchivePage,
} from '../../../shared/harness/codexArchive';
import { isAbsoluteCliPath } from '../../../shared/harness/cliPath';
import { detectCodexCli } from '../../studio/agent/codexCliDetect';
import { startAppServer, type AppServer } from '../codex/appServer';
import { envWithoutSecrets } from '../proxy/envSecret';

const threads = z.object({
  data: z.array(
    z.object({
      id: z.uuid(),
      name: z.string().nullish(),
      preview: z.string(),
      cwd: z.string(),
      status: z.object({ type: z.string() }),
      parentThreadId: z.string().nullable(),
      forkedFromId: z.string().nullable(),
    }),
  ),
  nextCursor: z.string().nullable(),
});
type Blocked = () => Promise<Set<string>>;

export async function archiveCommand(
  app: AppServer,
  request: ArchiveRequest,
  blocked: Blocked,
): Promise<ArchivePage> {
  const result = await app.call(
    'thread/list',
    {
      archived: request.kind !== 'archive',
      modelProviders: [],
      ...(request.kind === 'list'
        ? { limit: 50, cursor: request.cursor }
        : { includedThreadIds: [request.id] }),
    },
    threads,
  );
  // Recheck live tasks and fork metadata on the computer, after discovery.
  const skip = await blocked();
  const candidates = result.data.filter(
    (t) =>
      t.parentThreadId === null &&
      t.forkedFromId === null &&
      t.status.type === 'notLoaded' &&
      !skip.has(t.id),
  );
  if (request.kind === 'list') {
    return {
      rows: candidates.map((t) => ({
        id: t.id,
        title:
          (t.name ?? '').trim() ||
          t.preview.trim().slice(0, 150) ||
          'Untitled session',
        cwd: t.cwd,
      })),
      nextCursor: result.nextCursor,
    };
  }
  if (!candidates.some((t) => t.id === request.id))
    throw new Error('Session unavailable or in use.');
  const params = { threadId: request.id };
  if (request.kind === 'archive')
    await app.call('thread/archive', params, z.object({}));
  else
    await app.call(
      'thread/unarchive',
      params,
      z.object({ thread: z.object({ id: z.literal(request.id) }) }),
    );
  return { rows: [], nextCursor: null };
}

export async function codexArchive(
  request: ArchiveRequest,
  blocked: Blocked,
): Promise<ArchivePage> {
  const bin = await detectCodexCli();
  if (!bin || !isAbsoluteCliPath(bin)) throw new Error('Codex unavailable.');
  const app = startAppServer({
    bin,
    cwd: homedir(),
    env: envWithoutSecrets(process.env),
  });
  try {
    await app.initialize();
    return await archiveCommand(app, request, blocked);
  } finally {
    await app.close().catch(() => undefined);
  }
}
