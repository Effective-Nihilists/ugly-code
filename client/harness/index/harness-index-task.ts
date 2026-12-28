import { githubAuth, stopGithubLogin } from '../index/githubAuth';
import { gitSearch } from '../index/gitSearch';
import { gitWorkspace } from './gitWorkspace';
import { ArchiveRequest } from '../../../shared/harness/codexArchive';
import { codexArchive } from './codexArchive';
import { outputChunk } from '../index/taskOutput';
import { uploadChunk } from './chatUploads';
// Singleton Studio task `harness-index`: lists every local Claude and Codex
// session with its disk size and last activity, from local files only; of a
// Claude transcript it reads only the tail, of a Codex rollout only the head.
// Every payload is safeParsed.
import { withTimeout } from '../proxy/withTimeout';
import { queueStore } from '../proxy/queueStore';
import { SettingsRequest } from '../../../shared/harness/agentSettings';
import { personalSettings } from './personalSettings';
import { agentFiles } from './agentFiles';
import { codeReview } from '../git/codeReview';
import {
  HOST_GOING_AWAY_METHOD,
  defineTask,
  createNodeUglyNative,
  native,
  taskContext,
} from 'ugly-app/native';
import { z } from 'zod';
import { createHostTasks, startComputerLink } from '../remote/computerLink';
import { AwayReasonSchema } from '../../../shared/harness/remote';
import {
  deleteSession,
  getSessionInfo,
  getSessionMessages,
  listSessions,
  renameSession,
} from '@anthropic-ai/claude-agent-sdk';
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  ChangedSincePayloadSchema,
  IndexDeletePayloadSchema,
  IndexLivePayloadSchema,
  MarkSeenPayloadSchema,
  RenameSessionPayloadSchema,
  SetFavoritePayloadSchema,
  SubagentHistoryPayloadSchema,
} from '../../../shared/harness/schemas';
import {
  findSubagent,
  findSubagentDir,
  readSubagentItems,
} from './subagentHistory';
import {
  codexForkSummary,
  codexSubagentHistory,
  codexTitle,
} from './codexSubagents';
import {
  FindReposPayloadSchema,
  PathPayloadSchema,
  SetLastFolderPayloadSchema,
} from '../../../shared/harness/folderSchemas';
import { createFolderService } from './folderService';
import {
  aiEdit,
  aiInsert,
  aiReadFile,
  aiRemove,
  nodeWriteFs,
} from './aiCommentWrite';
import { insertedRecord } from './aiInserted';
import { scanAiComments } from './aiCommentScan';
import {
  AiEditRequestSchema,
  AiInsertRequestSchema,
  AiNoteRequestSchema,
  AiReadFileRequestSchema,
  AiScanRequestSchema,
  AiRemoveRequestSchema,
} from '../../../shared/harness/aiCommentSchemas';
import {
  handleCommits,
  handleDiff,
  handleRepos,
  handleTurns,
} from '../git/changesQueries';
import {
  changedSinceFirstSnapshot,
  pruneSessionRefs,
} from '../git/turnSnapshots';
import type { ForkRowDeps, IndexDeps } from './sessionIndex';
import {
  ForkComparePayloadSchema,
  ForkCreatePayloadSchema,
  ForkDiffPayloadSchema,
  ForkKeepPayloadSchema,
  ForkListPayloadSchema,
} from '../../../shared/harness/forks';
import { rowTitle } from '../../../shared/harness/title';
import { lastAssistantTextAfterTurn } from '../claude/adapter';
import { claudeForker } from '../forks/claudeForker';
import { codexForker } from '../forks/codexForker';
import { forkerFor, registerForker } from '../forks/forkers';
import {
  compareForks,
  createFork,
  deleteClaudeSession,
  deleteCodexThread,
  diffForks,
  keepFork,
  listForks,
  type ForkServiceDeps,
} from '../forks/forkService';
import { readForks } from '../forks/forkStore';
import { busySessions } from '../forks/sessionBusy';
import { proxyTaskId, reservedProxySessions } from '../proxy/proxyClient';
import {
  codexHomeDir,
  codexSessionRows,
  scanCodexSessions,
  deleteCodexSession,
  type CodexDeps,
} from './codexSessions';
import type { SessionRow } from '../../../shared/harness/types';
import {
  forgetFavorite,
  readFavorites,
  setFavorite,
  type FavoritesFs,
} from './favorites';
import { markManySeen, markSeen, readSeen } from './seen';
import {
  applyTitles,
  readTitles,
  renameSessionTo,
  setTitle,
} from './sessionTitles';
import { createWorkReader, handleSessionWork } from './sessionWorkQueries';
import { annotateForks, listSessionRows, totalsOf } from './sessionIndex';

const g = globalThis as typeof globalThis & { UglyNative?: unknown };
g.UglyNative = createNodeUglyNative();

const deps: IndexDeps = {
  home: homedir(),
  listSessions: () => listSessions(),
  stat: async (p) => {
    try {
      const s = await lstat(p);
      return { size: s.size, isDirectory: s.isDirectory() };
    } catch {
      return null;
    }
  },
  readdir: (p) => readdir(p),
  deleteSdkSession: (id, cwd) =>
    deleteSession(id, cwd !== undefined ? { dir: cwd } : {}),
  rm: (p, o) => rm(p, o),
  pruneRefs: async (cwd, sessionId) => {
    await pruneSessionRefs(cwd, sessionId);
  },
  // Only the transcript's tail, for the last message time; nothing else is read.
  readRange: async (p, start, length) => {
    const fh = await open(p, 'r');
    try {
      const buf = Buffer.alloc(length);
      const { bytesRead } = await fh.read(buf, 0, length, start);
      return buf.subarray(0, bytesRead).toString('utf8');
    } finally {
      await fh.close();
    }
  },
};

const codexDeps: CodexDeps = {
  codexHome: codexHomeDir(process.env, homedir()),
  stat: async (p) => {
    try {
      const s = await lstat(p);
      return { size: s.size, mtimeMs: s.mtimeMs, isDirectory: s.isDirectory() };
    } catch {
      return null;
    }
  },
  readdir: deps.readdir,
  // Only a rollout's head (session_meta, first prompt) and session_index.jsonl.
  readRange: deps.readRange,
  rm: (p) => rm(p, { force: true }),
  pruneRefs: deps.pruneRefs,
};

/** Primary rollout first, then the files belonging to its sub-agents. */
const codexPaths = async (id: string) =>
  (await scanCodexSessions(codexDeps)).find((s) => s.sessionId === id)?.paths ??
  [];
const sessionWork = createWorkReader({ home: deps.home, codexPaths });

/** Claude and Codex rows, forks marked; a failed Codex scan never hides the Claude list. */
async function scanRows(): Promise<SessionRow[]> {
  const [claude, codex, titles] = await Promise.all([
    listSessionRows(deps, []),
    codexSessionRows(codexDeps, []).catch((e: unknown) => {
      console.warn('harness-index: scanning Codex sessions failed', e);
      return [];
    }),
    // An unreadable names file must never hide the session list.
    readTitles(favFs, deps.home).catch((e: unknown) => {
      console.error('harness-index: reading session names failed', e);
      return {};
    }),
  ]);
  return annotateForks([...claude, ...applyTitles(codex, titles)], forkRows);
}

// A sidebar poll, a session open and a phone refresh can coincide. Share
// the in-progress filesystem scan only, then apply each caller's live ids.
let scanning: Promise<SessionRow[]> | undefined;
async function allRows(live: string[]): Promise<SessionRow[]> {
  // A hung provider must not permanently pin all future refreshes.
  scanning ??= withTimeout(scanRows(), 15000).finally(() => {
    scanning = undefined;
  });
  const rows = await scanning;
  const ids = new Set(live);
  return rows.map((row) =>
    ids.has(row.sessionId) ? { ...row, status: 'idle' } : row,
  );
}

/** The page's and the phone's rename: one path, so both show the same name. */
function renameHere(sessionId: string, title: string): Promise<string> {
  return renameSessionTo(
    {
      rows: () => allRows([]),
      // Ids are UUIDs: with no dir the SDK searches every project (forks move).
      renameClaude: (id, name) => renameSession(id, name),
      fs: favFs,
      home: deps.home,
    },
    sessionId,
    title,
  );
}

const favFs: FavoritesFs = {
  readFile: (p) => readFile(p, 'utf8'),
  writeFile: (p, d) => writeFile(p, d, 'utf8'),
  rename: (a, b) => rename(a, b),
  mkdir: async (p) => {
    await mkdir(p, { recursive: true });
  },
};
registerForker(claudeForker);
registerForker(codexForker);

/** The running sessions of this computer, by session id. */
const proxyTasks = createHostTasks({
  origin: undefined,
  listSessionRows: (live) => allRows(live),
});

const forkDeps: ForkServiceDeps = {
  home: deps.home,
  fs: favFs,
  forkerFor,
  // Ids are UUIDs: search every project, so a removed worktree cannot hide a
  // transcript. Codex reads its rollout (found by the Home scan).
  readSummary: async ({ harness, sessionId, afterTurn }) =>
    harness === 'claude'
      ? lastAssistantTextAfterTurn(
          await getSessionMessages(sessionId),
          afterTurn,
        )
      : codexForkSummary(codexDeps, sessionId, afterTurn),
  titleOf: async ({ harness, sessionId }) => {
    if (harness !== 'claude')
      return (
        (await readTitles(favFs, deps.home))[sessionId] ??
        (await codexTitle(codexDeps, sessionId))
      );
    const info = await getSessionInfo(sessionId);
    return info ? rowTitle(info) : '';
  },
  deleteConversation: async ({ harness, sessionId, cwd }) => {
    if (harness === 'claude') await deleteSession(sessionId, { dir: cwd });
    else await deleteCodexSession(codexDeps, sessionId, []);
    queueStore(deps.home, harness).write(sessionId, []);
  },
  busy: async (ids) => {
    const reserved = await reservedProxySessions();
    const busy = await busySessions(proxyTasks, ids);
    return ids.filter((id) => reserved.has(id) || busy.includes(id));
  },
  sessionExists: async (harness, sessionId) => {
    const found =
      harness === 'claude'
        ? (await getSessionInfo(sessionId)) !== undefined
        : (await scanCodexSessions(codexDeps)).some(
            (s) => s.sessionId === sessionId,
          );
    // A new session is on disk only after its first message.
    return found || (await proxyTasks.liveSessions()).includes(sessionId);
  },
  stopProxy: async (harness, sessionId) => {
    const id = proxyTaskId(harness, sessionId);
    const running = async (): Promise<boolean> =>
      (await native.task.enum()).some(
        (t) => t.id === id && t.status === 'running',
      );
    if (!(await running())) return;
    await native.task.stop(id);
    if (await running()) throw new Error(`${id} is still running`);
  },
  now: () => Date.now(),
  newId: () => crypto.randomUUID(),
};

const forkRows: ForkRowDeps = {
  records: () => readForks(favFs, deps.home),
  exists: async (p) => (await deps.stat(p)) !== null,
};

const folders = createFolderService({
  home: homedir(),
  stateDir: join(homedir(), '.ugly-code'),
  sessions: async () =>
    (await listSessions()).map((s) => ({
      cwd: s.cwd ?? '',
      lastActive: s.lastModified,
    })),
});

// Phone access: the computer link. Studio hands a task started with an `origin`
// param the user's session token as UGLY_AUTH_TOKEN; without both it stays off.
const IndexParamsSchema = z.object({ origin: z.url().optional() }).nullish();
const indexParams = IndexParamsSchema.safeParse(taskContext().params);
const link = startComputerLink({
  origin: indexParams.success
    ? (indexParams.data?.origin ?? undefined)
    : undefined,
  token: (
    globalThis as { process?: { env?: Record<string, string | undefined> } }
  ).process?.env?.UGLY_AUTH_TOKEN,
  // Claude and Codex rows: the link starts each with its own harness.
  listSessionRows: (live) => allRows(live),
  folders,
  codexPaths,
  sessionWork,
  // Active forks get one "A fork finished" push per turn end.
  forkIds: async () =>
    new Set(
      (await readForks(favFs, deps.home))
        .filter((r) => r.status === 'active')
        .map((r) => r.forkId),
    ),
  seenTimes: async () => (await readSeen(favFs, deps.home, Date.now())).seen,
  // The same fork service the desktop calls below; the link resolves every folder.
  forks: {
    records: () => listForks(forkDeps),
    create: (p) => createFork(forkDeps, p),
    compare: (p) => compareForks(forkDeps, p),
    diff: (p) => diffForks(forkDeps, p),
    keep: (p) => keepFork(forkDeps, p),
    seen: () => readSeen(favFs, deps.home, Date.now()),
    markSeen: async (sessionId, at) => {
      await markSeen(favFs, deps.home, sessionId, at, Date.now());
    },
  },
  // This computer's favorites and names are the only copy; phones read and write them here.
  shelf: {
    markSessionsSeen: async (marks) => {
      await markManySeen(favFs, deps.home, marks, Date.now());
    },
    favorites: () => readFavorites(favFs, deps.home),
    setFavorite: async (id, on) => {
      await setFavorite(favFs, deps.home, id, on);
    },
    rename: renameHere,
  },
});
const writeFs = nodeWriteFs();

function writeErr(e: unknown) {
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

const RenamePayloadSchema = z.object({
  name: z.string().trim().min(1).max(60),
});
const GoingAwayPayloadSchema = z.object({ reason: AwayReasonSchema });
const PhoneAccessPayloadSchema = z.object({
  enabled: z.boolean(),
  alwaysOn: z.boolean().optional(),
});

function liveOf(p: unknown): string[] {
  const r = IndexLivePayloadSchema.safeParse(p);
  if (!r.success) {
    console.error('harness-index: bad live payload', r.error.message);
    throw new Error(`harness-index: bad payload: ${r.error.message}`);
  }
  return r.data?.live ?? [];
}

defineTask({
  upgrade: { strategy: 'graceful', timeoutMs: 10000, onTimeout: 'force' },
  async onShutdown({ reason }) {
    stopGithubLogin();
    if (reason === 'upgrade') await link.goingAway('update');
  },
  onCall: {
    outputChunk,
    list: async (p: unknown) => allRows(liveOf(p)),
    totals: async (p: unknown) => totalsOf(await allRows(liveOf(p))),
    turns: (p: unknown) => handleTurns(p),
    diff: (p: unknown) => handleDiff(p, sessionWork),
    codeReview: (p: unknown) => codeReview(p, sessionWork),
    commits: (p: unknown) => handleCommits(p),
    repos: (p: unknown) => handleRepos(p, sessionWork),
    sessionWork: (p: unknown) => handleSessionWork(p, sessionWork),
    changedSince: async (p: unknown) => {
      const r = ChangedSincePayloadSchema.safeParse(p);
      if (!r.success) return { error: 'Invalid changedSince request' };
      try {
        return {
          changes: await changedSinceFirstSnapshot(
            r.data.cwd,
            r.data.sessionId,
          ),
        };
      } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) };
      }
    },
    homeDir: () => folders.homeDir(),
    githubAuth,
    gitSearch: (payload: unknown) => gitSearch(payload),
    gitWorkspace: (payload: unknown) => gitWorkspace(payload),
    pickerStart: () => folders.pickerStart(),
    setLastFolder: async (p: unknown) => {
      const r = SetLastFolderPayloadSchema.safeParse(p);
      return r.success
        ? folders.setLastFolder(r.data.path, r.data.harness)
        : { ok: false };
    },
    listDir: async (p: unknown) => {
      const r = PathPayloadSchema.safeParse(p);
      if (!r.success) return { error: 'Invalid listDir request' };
      try {
        return await folders.listDir(r.data.path);
      } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) };
      }
    },
    findRepos: (p: unknown) => {
      const r = FindReposPayloadSchema.safeParse(p);
      return folders.findRepos(r.success ? r.data?.refresh : undefined);
    },
    deleteSession: async (p: unknown) => {
      const r = IndexDeletePayloadSchema.safeParse(p);
      if (!r.success) {
        console.error(
          'harness-index: bad deleteSession payload',
          r.error.message,
        );
        return { ok: false };
      }
      const { sessionId, cwd, live, harness } = r.data;
      if ((await reservedProxySessions()).has(sessionId)) return { ok: false };
      let res: { ok: boolean };
      if (harness === 'codex') {
        res = await deleteCodexThread(codexDeps, forkDeps, {
          sessionId,
          live: live ?? [],
        });
      } else {
        res = await deleteClaudeSession(deps, forkDeps, {
          sessionId,
          cwd,
          live: live ?? [],
        });
      }
      if (res.ok) {
        try {
          queueStore(deps.home, harness).write(sessionId, []);
        } catch (e) {
          console.warn('harness-index: dropping a deleted queue failed', e);
        }
        try {
          await forgetFavorite(favFs, deps.home, sessionId);
        } catch (e) {
          console.warn('harness-index: dropping a deleted favorite failed', e);
        }
        await setTitle(favFs, deps.home, sessionId, null).catch(
          (e: unknown) => {
            console.warn('harness-index: dropping a deleted name failed', e);
          },
        );
      }
      return res;
    },
    subagentHistory: async (p: unknown) => {
      const r = SubagentHistoryPayloadSchema.safeParse(p);
      if (!r.success) return { error: 'Invalid subagentHistory request' };
      const { cwd, sessionId, toolUseId, agentId, harness } = r.data;
      try {
        if (harness === 'codex')
          return await codexSubagentHistory(
            codexDeps,
            sessionId,
            toolUseId,
            agentId,
          );
        const custom = process.env.CLAUDE_CONFIG_DIR?.trim();
        const configRoot =
          custom !== undefined && custom !== ''
            ? custom
            : join(deps.home, '.claude');
        const dir = await findSubagentDir(configRoot, cwd, sessionId);
        const meta =
          dir === null ? null : await findSubagent(dir, toolUseId, agentId);
        if (meta === null)
          return { meta: null, items: [], omitted: 0, bytes: 0 };
        const h = await readSubagentItems(meta.path);
        return { meta, items: h.items, omitted: h.omitted, bytes: h.bytes };
      } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) };
      }
    },
    renameSession: async (p: unknown) => {
      const r = RenameSessionPayloadSchema.safeParse(p);
      if (!r.success) return { ok: false, error: 'Invalid rename request' };
      try {
        return {
          ok: true,
          title: await renameHere(r.data.sessionId, r.data.title),
        };
      } catch (e) {
        return writeErr(e);
      }
    },
    listFavorites: async () => ({ ids: await readFavorites(favFs, deps.home) }),
    aiInsert: async (p: unknown) => {
      const r = AiInsertRequestSchema.safeParse(p);
      if (!r.success) return { ok: false, error: 'Invalid aiInsert request' };
      return aiInsert(writeFs, r.data, insertedRecord).catch(writeErr);
    },
    aiEdit: async (p: unknown) => {
      const r = AiEditRequestSchema.safeParse(p);
      if (!r.success) return { ok: false, error: 'Invalid aiEdit request' };
      return aiEdit(writeFs, r.data, insertedRecord).catch(writeErr);
    },
    aiRemove: async (p: unknown) => {
      const r = AiRemoveRequestSchema.safeParse(p);
      if (!r.success) return { ok: false, error: 'Invalid aiRemove request' };
      return aiRemove(writeFs, r.data).catch(writeErr);
    },
    aiNote: async (p: unknown) => {
      const r = AiNoteRequestSchema.safeParse(p);
      if (!r.success) return { ok: false, error: 'Invalid aiNote request' };
      insertedRecord.note(r.data.path, r.data.body, Date.now());
      // The scan reports real paths: note under the resolved one too.
      const real = await realpath(r.data.path).catch(() => null);
      if (real !== null) insertedRecord.note(real, r.data.body, Date.now());
      return { ok: true };
    },
    aiScan: async (p: unknown) => {
      const r = AiScanRequestSchema.safeParse(p);
      if (!r.success)
        return {
          comments: [],
          truncated: false,
          timedOut: false,
          scannedAt: Date.now(),
          errors: ['Invalid aiScan request'],
        };
      return scanAiComments(r.data, insertedRecord);
    },
    aiReadFile: async (p: unknown) => {
      const r = AiReadFileRequestSchema.safeParse(p);
      if (!r.success) return { ok: false, error: 'Invalid aiReadFile request' };
      return aiReadFile(writeFs, r.data);
    },
    computer: () => link.computer(),
    renameComputer: async (p: unknown) => {
      const r = RenamePayloadSchema.safeParse(p);
      if (!r.success)
        throw new Error('harness-index: bad renameComputer payload');
      return link.rename(r.data.name);
    },
    remoteStatus: () => ({ ...link.status(), direct: true }),
    machineChecks: () => link.machineChecks(),
    // Studio is leaving (1.5 s budget): one last heartbeat with the reason. Never throws.
    [HOST_GOING_AWAY_METHOD]: async (p: unknown) => {
      const r = GoingAwayPayloadSchema.safeParse(p);
      if (!r.success) return { ok: false };
      try {
        await link.goingAway(r.data.reason);
        return { ok: true };
      } catch {
        return { ok: false };
      }
    },
    setPhoneAccess: async (p: unknown) => {
      const r = PhoneAccessPayloadSchema.safeParse(p);
      if (!r.success)
        throw new Error('harness-index: bad setPhoneAccess payload');
      return link.setEnabled(r.data.enabled, r.data.alwaysOn);
    },
    setFavorite: async (p: unknown) => {
      const r = SetFavoritePayloadSchema.safeParse(p);
      if (!r.success) {
        console.error(
          'harness-index: bad setFavorite payload',
          r.error.message,
        );
        throw new Error(`harness-index: bad payload: ${r.error.message}`);
      }
      return {
        ids: await setFavorite(
          favFs,
          deps.home,
          r.data.sessionId,
          r.data.favorite,
        ),
      };
    },
    forkCreate: async (p: unknown) => {
      const r = ForkCreatePayloadSchema.safeParse(p);
      if (!r.success) return { ok: false, error: 'Invalid forkCreate request' };
      // The prompt is sent by the page once the fork's session opens.
      const { harness, sessionId, cwd, turn, title } = r.data;
      return createFork(forkDeps, { harness, sessionId, cwd, turn, title });
    },
    forkList: async (p: unknown) => {
      const r = ForkListPayloadSchema.safeParse(p);
      if (!r.success) {
        console.error('harness-index: bad forkList payload', r.error.message);
        throw new Error(`harness-index: bad payload: ${r.error.message}`);
      }
      return listForks(forkDeps, r.data.rootSessionId);
    },
    forkCompare: async (p: unknown) => {
      const r = ForkComparePayloadSchema.safeParse(p);
      if (!r.success) return { error: 'Invalid forkCompare request' };
      return compareForks(forkDeps, r.data);
    },
    forkDiff: async (p: unknown) => {
      const r = ForkDiffPayloadSchema.safeParse(p);
      if (!r.success) return { error: 'Invalid forkDiff request' };
      return diffForks(forkDeps, r.data);
    },
    forkKeep: async (p: unknown) => {
      const r = ForkKeepPayloadSchema.safeParse(p);
      if (!r.success) return { ok: false, error: 'Invalid forkKeep request' };
      return keepFork(forkDeps, r.data);
    },
    uploadChunk: async (p: unknown) => {
      const { sessionId, part } = z
        .object({ sessionId: z.string(), part: z.unknown() })
        .parse(p);
      return uploadChunk(sessionId, part);
    },
    codexArchive: async (p: unknown) => {
      const request = ArchiveRequest.parse(p);
      return codexArchive(request, async () => {
        const records = await readForks(favFs, deps.home, { repair: false });
        const blocked = new Set(
          records.flatMap((r) =>
            r.status === 'active'
              ? [r.forkId, r.sourceSessionId, r.rootSessionId]
              : [r.forkId],
          ),
        );
        for (const id of await proxyTasks.liveSessions()) blocked.add(id);
        for (const id of await reservedProxySessions()) blocked.add(id);
        return blocked;
      });
    },
    personalSettings: async (p: unknown) => {
      const { harness, request } = z
        .object({
          harness: z.enum(['claude', 'codex']),
          request: SettingsRequest,
        })
        .parse(p);
      return personalSettings(harness, request);
    },
    agentFiles: async (p: unknown) => {
      const { harness, cwd, skills } = z
        .object({
          harness: z.enum(['codex', 'claude']),
          cwd: z.string().min(1),
          skills: z.boolean(),
        })
        .parse(p);
      const home = homedir();
      return agentFiles(
        harness,
        cwd,
        home,
        harness === 'codex'
          ? codexHomeDir(process.env, home)
          : (process.env.CLAUDE_CONFIG_DIR ?? join(home, '.claude')),
        skills,
      );
    },
    listSeen: async () => readSeen(favFs, deps.home, Date.now()),
    markManySeen: async (p: unknown) =>
      markManySeen(
        favFs,
        deps.home,
        MarkSeenPayloadSchema.array().parse(p),
        Date.now(),
      ),
    markSeen: async (p: unknown) => {
      const r = MarkSeenPayloadSchema.safeParse(p);
      if (!r.success) {
        console.error('harness-index: bad markSeen payload', r.error.message);
        throw new Error(`harness-index: bad payload: ${r.error.message}`);
      }
      return markSeen(
        favFs,
        deps.home,
        r.data.sessionId,
        r.data.at,
        Date.now(),
      );
    },
  },
});
