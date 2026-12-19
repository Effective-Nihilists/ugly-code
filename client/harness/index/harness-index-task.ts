// Singleton Studio task `harness-index`: lists every local Claude session with disk
// size and watch-only status, from local files only. Never reads transcript contents.
import { defineTask, createNodeUglyNative, native } from 'ugly-app/native';
import { deleteSession, getSessionMessages, listSessions } from '@anthropic-ai/claude-agent-sdk';
import { lstat, readdir, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import {
  IndexDeletePayloadSchema,
  IndexLivePayloadSchema,
} from '../../../shared/harness/schemas';
import { handleCommits, handleDiff, handleTurns } from '../git/changesQueries';
import type { IndexDeps } from './sessionIndex';
import { readHistory } from './sessionHistory';
import { deleteSessionGuarded, listSessionRows, totalsOf } from './sessionIndex';

const g = globalThis as typeof globalThis & { UglyNative?: unknown };
g.UglyNative = createNodeUglyNative();

function runPs(): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = '';
    const proc = native.process.spawn('ps', ['-axo', 'pid=,args=']);
    proc.onStdout((c) => (out += c));
    proc.onError((e) => {
      reject(new Error(e));
    });
    proc.onExit(() => {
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
  runPs,
  now: () => Date.now(),
  deleteSdkSession: (id, cwd) => deleteSession(id, { dir: cwd }),
  rm: (p, o) => rm(p, o),
};

defineTask({
  onCall: {
    list: async (p: unknown) => {
      const live = IndexLivePayloadSchema.parse(p)?.live ?? [];
      return listSessionRows(deps, live);
    },
    totals: async (p: unknown) => {
      const live = IndexLivePayloadSchema.parse(p)?.live ?? [];
      return totalsOf(await listSessionRows(deps, live));
    },
    history: (p: unknown) =>
      readHistory((sessionId, cwd) => getSessionMessages(sessionId, { dir: cwd }), p),
    turns: (p: unknown) => handleTurns(p),
    diff: (p: unknown) => handleDiff(p),
    commits: (p: unknown) => handleCommits(p),
    deleteSession: async (p: unknown) => {
      const { sessionId, cwd, live } = IndexDeletePayloadSchema.parse(p);
      return deleteSessionGuarded(deps, sessionId, cwd, live ?? []);
    },
  },
});
