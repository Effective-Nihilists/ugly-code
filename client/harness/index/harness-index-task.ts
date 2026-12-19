// Singleton Studio task `harness-index`: lists every local Claude session with disk
// size and watch-only status, from local files only. Never reads transcript contents
// except for the `history` call of a watched session. Every payload is safeParsed.
import { defineTask, createNodeUglyNative, native } from 'ugly-app/native';
import { deleteSession, getSessionMessages, listSessions } from '@anthropic-ai/claude-agent-sdk';
import { lstat, readdir, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import {
  ChangedSincePayloadSchema,
  IndexDeletePayloadSchema,
  IndexLivePayloadSchema,
} from '../../../shared/harness/schemas';
import { handleCommits, handleDiff, handleTurns } from '../git/changesQueries';
import { changedSinceFirstSnapshot, pruneSessionRefs } from '../git/turnSnapshots';
import { claudeSessionPaths } from './sessionDisk';
import type { IndexDeps } from './sessionIndex';
import { readHistory } from './sessionHistory';
import { deleteSessionGuarded, listSessionRows, totalsOf } from './sessionIndex';
import { parseLsofCwds } from './watchDetect';

const g = globalThis as typeof globalThis & { UglyNative?: unknown };
g.UglyNative = createNodeUglyNative();

const LSOF_TIMEOUT_MS = 2000;

/** Run a command and collect stdout; killed (resolving what it printed) after `timeoutMs`. */
function runCollect(cmd: string, args: string[], timeoutMs?: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = '';
    const proc = native.process.spawn(cmd, args);
    const timer =
      timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            try {
              proc.kill('SIGKILL');
            } catch {
              /* already gone */
            }
            resolve(out);
          }, timeoutMs);
    proc.onStdout((c) => (out += c));
    proc.onError((e) => {
      clearTimeout(timer);
      reject(new Error(e));
    });
    proc.onExit(() => {
      clearTimeout(timer);
      resolve(out);
    });
  });
}

const deps: IndexDeps = {
  home: homedir(),
  listSessions: () => listSessions(),
  stat: async (p) => {
    try {
      const s = await lstat(p);
      return { size: s.size, isDirectory: s.isDirectory(), mtimeMs: s.mtimeMs };
    } catch {
      return null;
    }
  },
  readdir: (p) => readdir(p),
  runPs: () => runCollect('ps', ['-axo', 'pid=,ppid=,args=']),
  cwdsOf: async (pids) =>
    parseLsofCwds(await runCollect('lsof', ['-a', '-d', 'cwd', '-p', pids.join(','), '-Fn'], LSOF_TIMEOUT_MS)),
  now: () => Date.now(),
  deleteSdkSession: (id, cwd) => deleteSession(id, { dir: cwd }),
  rm: (p, o) => rm(p, o),
  pruneRefs: async (cwd, sessionId) => {
    await pruneSessionRefs(cwd, sessionId);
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

async function stampOf(sessionId: string, cwd: string): Promise<{ size: number; mtimeMs: number } | null> {
  const st = await deps.stat(claudeSessionPaths(deps.home, cwd, sessionId)[0]);
  return st === null ? null : { size: st.size, mtimeMs: st.mtimeMs };
}

defineTask({
  onCall: {
    list: async (p: unknown) => listSessionRows(deps, liveOf(p)),
    totals: async (p: unknown) => totalsOf(await listSessionRows(deps, liveOf(p))),
    history: (p: unknown) =>
      readHistory((sessionId, cwd) => getSessionMessages(sessionId, { dir: cwd }), p, stampOf),
    turns: (p: unknown) => handleTurns(p),
    diff: (p: unknown) => handleDiff(p),
    commits: (p: unknown) => handleCommits(p),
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
      return deleteSessionGuarded(deps, sessionId, cwd, live ?? []);
    },
  },
});
