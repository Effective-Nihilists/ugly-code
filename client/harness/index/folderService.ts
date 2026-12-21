// The folder picker's task-side service: home folder, the start folder (last one
// used, else home), folder listings and the cached repo scan. State lives in
// <stateDir>/new-session.json; the scan is also kept in memory so reopening the
// popup is instant while a background rescan freshens it.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  NewSessionStateSchema,
  type FindReposReply,
  type NewSessionState,
  type PickerStartReply,
} from '../../../shared/harness/folderSchemas';
import type { HarnessKind } from '../../../shared/harness/types';
import {
  defaultScanRoots,
  listFolder,
  rankRepos,
  resolveStartFolder,
  scanRepos,
  type FolderListing,
  type ScanResult,
  type ScannedRepo,
} from './folderScan';

export interface FolderServiceDeps {
  home: string;
  /** Usually ~/.ugly-code. */
  stateDir: string;
  sessions: () => Promise<{ cwd: string; lastActive: number }[]>;
  scan?: () => Promise<ScanResult>;
  now?: () => number;
}

export const SCAN_TIME_BUDGET_MS = 2000;
export const SCAN_CAP = 200;
/** A cached scan older than this is refreshed in the background on the next ask. */
export const SCAN_STALE_MS = 60_000;

export interface FolderService {
  homeDir: () => { home: string };
  pickerStart: () => Promise<PickerStartReply>;
  setLastFolder: (
    path: string,
    harness?: HarnessKind,
  ) => Promise<{ ok: boolean }>;
  listDir: (path: string) => Promise<FolderListing>;
  findRepos: (refresh?: boolean) => Promise<FindReposReply>;
  /** Resolves when any running background scan settles (tests). */
  idle: () => Promise<void>;
}

export function createFolderService(d: FolderServiceDeps): FolderService {
  const now = d.now ?? Date.now;
  const file = join(d.stateDir, 'new-session.json');
  const scan =
    d.scan ??
    (() =>
      scanRepos({
        roots: defaultScanRoots(d.home),
        maxDepth: 3,
        cap: SCAN_CAP,
        timeBudgetMs: SCAN_TIME_BUDGET_MS,
      }));

  let state: NewSessionState | null = null;
  let mem: { at: number; repos: ScannedRepo[] } | null = null;
  let running: Promise<void> | null = null;

  async function load(): Promise<NewSessionState> {
    if (state) return state;
    try {
      const r = NewSessionStateSchema.safeParse(
        JSON.parse(await readFile(file, 'utf8')),
      );
      if (!r.success)
        console.error(
          'harness-index: ignoring malformed new-session.json',
          r.error.message,
        );
      state = r.success ? r.data : {};
    } catch {
      state = {};
    }
    return state;
  }

  async function save(patch: Partial<NewSessionState>): Promise<void> {
    const next = { ...(await load()), ...patch };
    state = next;
    await mkdir(d.stateDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(next));
    await rename(tmp, file);
  }

  function rescan(): Promise<void> {
    running ??= (async () => {
      try {
        const r = await scan();
        mem = { at: now(), repos: r.repos };
        await save({ scan: mem }).catch((e: unknown) => {
          console.warn('harness-index: could not write the repo cache', e);
        });
      } catch (e) {
        console.warn('harness-index: repo scan failed', e);
      } finally {
        running = null;
      }
    })();
    return running;
  }

  async function reply(): Promise<FindReposReply> {
    const snap = mem;
    const refreshing = running !== null;
    let sessions: { cwd: string; lastActive: number }[] = [];
    try {
      sessions = await d.sessions();
    } catch (e) {
      console.warn(
        'harness-index: listing sessions for the repo list failed',
        e,
      );
    }
    return {
      repos: rankRepos(snap?.repos ?? [], sessions),
      scannedAt: snap?.at ?? 0,
      refreshing,
    };
  }

  return {
    homeDir: () => ({ home: d.home }),
    pickerStart: async () => {
      const s = await load();
      return {
        home: d.home,
        start: await resolveStartFolder(s.lastFolder ?? null, d.home),
        ...(s.harness !== undefined ? { harness: s.harness } : {}),
      };
    },
    setLastFolder: async (path, harness) => {
      if (!path.startsWith('/')) return { ok: false };
      await save({
        lastFolder: path,
        ...(harness !== undefined ? { harness } : {}),
      });
      return { ok: true };
    },
    listDir: (path) => listFolder(path),
    findRepos: async (refresh) => {
      if (!mem) {
        const s = await load();
        if (s.scan) mem = s.scan;
      }
      if (!mem) await rescan();
      else if (refresh === true || now() - mem.at > SCAN_STALE_MS)
        void rescan();
      return reply();
    },
    idle: async () => {
      if (running) await running;
    },
  };
}
