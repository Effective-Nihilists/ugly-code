// Data sources for the shared harness views. The desktop passes nothing and gets
// the local sources below; the phone passes relay-backed ones. Views read and
// commit only through these, so the same UI runs on both.
import type {
  FindReposReply,
  PickerStartReply,
} from '../../../shared/harness/folderSchemas';
import type { HarnessKind } from '../../../shared/harness/types';
import { commitFiles } from '../../studio/panels/gitCommit';
import type { CommitInfo } from '../git/commitLog';
import type { DiffScope } from '../git/turnSnapshots';
import {
  findRepos,
  listDir,
  pickerStart,
  setLastFolder,
  type FolderListing,
} from '../index/folderClient';
import {
  findSessionRepos,
  listRecentCommits,
  listSessionTurns,
  readScopeDiff,
  type SessionReposInfo,
} from '../index/indexClient';
import { resolveInside } from '../native/containment';
import { listTree, type TreeEntry } from '../native/listTree';
import {
  nativeCodeFs,
  readCodeFile,
  type CodeFileResult,
} from '../native/readCodeFile';

export type { FolderListing };

export interface FolderSource {
  pickerStart(): Promise<PickerStartReply>;
  listDir(path: string): Promise<FolderListing>;
  findRepos(refresh?: boolean): Promise<FindReposReply>;
  /** `harness`: the Claude / Codex pick to remember with the folder. */
  setLastFolder(path: string, harness?: HarnessKind): Promise<void>;
}

export interface ChangesSource {
  turns(cwd: string): Promise<number[]>;
  diff(
    cwd: string,
    scope: DiffScope,
  ): Promise<{
    diff: string | null;
    truncated: boolean;
    /** This session scope: files of the diff that are already committed. */
    committed?: string[];
  }>;
  commits(cwd: string): Promise<CommitInfo[]>;
  repos(cwd: string, paths: string[]): Promise<SessionReposInfo>;
  commit(
    cwd: string,
    paths: string[],
    message: string,
  ): Promise<{ ok: boolean; out: string }>;
}

export interface FileSource {
  /** `root`, when given, is the project folder `dir` must stay inside. */
  tree(dir: string, root?: string): Promise<TreeEntry[]>;
  read(path: string, cwd: string): Promise<CodeFileResult>;
}

export const localFolderSource: FolderSource = {
  pickerStart,
  listDir,
  findRepos,
  setLastFolder,
};

/** `sessionCwd`: the session's folder; the view names the repo inside it. */
export function localChangesSource(
  sessionId: string,
  sessionCwd: string,
): ChangesSource {
  return {
    turns: (cwd) => listSessionTurns(cwd, sessionId),
    diff: (cwd, scope) => readScopeDiff(cwd, sessionId, scope, sessionCwd),
    commits: listRecentCommits,
    repos: (cwd, paths) => findSessionRepos(cwd, paths, sessionId),
    commit: (cwd, paths, message) =>
      commitFiles(cwd, paths, message, { exact: true }),
  };
}

export const localFileSource: FileSource = {
  tree: async (dir, root) => {
    // A folder link that resolves outside the root is refused, not listed.
    if (root !== undefined && (await resolveInside(dir, root)) === null)
      throw new Error('That folder leads outside this project.');
    return listTree(nativeCodeFs, dir);
  },
  read: (path, cwd) => readCodeFile(nativeCodeFs, path, cwd),
};
