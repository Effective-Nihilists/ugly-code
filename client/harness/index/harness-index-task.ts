// Singleton Studio task `harness-index`: lists every local Claude session with its
// disk size, from local files only; never reads transcript contents. Every payload
// is safeParsed.
import { defineTask, createNodeUglyNative } from 'ugly-app/native';
import { deleteSession, listSessions } from '@anthropic-ai/claude-agent-sdk';
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import {
  ChangedSincePayloadSchema,
  IndexDeletePayloadSchema,
  IndexLivePayloadSchema,
  SetFavoritePayloadSchema,
} from '../../../shared/harness/schemas';
import { handleCommits, handleDiff, handleRepos, handleTurns } from '../git/changesQueries';
import { changedSinceFirstSnapshot, pruneSessionRefs } from '../git/turnSnapshots';
import type { IndexDeps } from './sessionIndex';
import { forgetFavorite, readFavorites, setFavorite, type FavoritesFs } from './favorites';
import { deleteSessionGuarded, listSessionRows, totalsOf } from './sessionIndex';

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
  deleteSdkSession: (id, cwd) => deleteSession(id, { dir: cwd }),
  rm: (p, o) => rm(p, o),
  pruneRefs: async (cwd, sessionId) => {
    await pruneSessionRefs(cwd, sessionId);
  },
};

const favFs: FavoritesFs = {
  readFile: (p) => readFile(p, 'utf8'),
  writeFile: (p, d) => writeFile(p, d, 'utf8'),
  rename: (a, b) => rename(a, b),
  mkdir: async (p) => {
    await mkdir(p, { recursive: true });
  },
};

function liveOf(p: unknown): string[] {
  const r = IndexLivePayloadSchema.safeParse(p);
  if (!r.success) {
    console.error('harness-index: bad live payload', r.error.message);
    throw new Error(`harness-index: bad payload: ${r.error.message}`);
  }
  return r.data?.live ?? [];
}

defineTask({
  onCall: {
    list: async (p: unknown) => listSessionRows(deps, liveOf(p)),
    totals: async (p: unknown) => totalsOf(await listSessionRows(deps, liveOf(p))),
    turns: (p: unknown) => handleTurns(p),
    diff: (p: unknown) => handleDiff(p),
    commits: (p: unknown) => handleCommits(p),
    repos: (p: unknown) => handleRepos(p),
    changedSince: async (p: unknown) => {
      const r = ChangedSincePayloadSchema.safeParse(p);
      if (!r.success) return { error: 'Invalid changedSince request' };
      try {
        return { changes: await changedSinceFirstSnapshot(r.data.cwd, r.data.sessionId) };
      } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) };
      }
    },
    deleteSession: async (p: unknown) => {
      const r = IndexDeletePayloadSchema.safeParse(p);
      if (!r.success) {
        console.error('harness-index: bad deleteSession payload', r.error.message);
        return { ok: false };
      }
      const { sessionId, cwd, live } = r.data;
      const res = await deleteSessionGuarded(deps, sessionId, cwd, live ?? []);
      if (res.ok) {
        try {
          await forgetFavorite(favFs, deps.home, sessionId);
        } catch (e) {
          console.warn('harness-index: dropping a deleted favorite failed', e);
        }
      }
      return res;
    },
    listFavorites: async () => ({ ids: await readFavorites(favFs, deps.home) }),
    setFavorite: async (p: unknown) => {
      const r = SetFavoritePayloadSchema.safeParse(p);
      if (!r.success) {
        console.error('harness-index: bad setFavorite payload', r.error.message);
        throw new Error(`harness-index: bad payload: ${r.error.message}`);
      }
      return { ids: await setFavorite(favFs, deps.home, r.data.sessionId, r.data.favorite) };
    },
  },
});
