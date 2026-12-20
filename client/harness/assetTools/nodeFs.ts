// Node file operations for the asset tools (the proxy task is a Node process). A new
// file is created with O_EXCL, so two parallel calls never write the same name and a
// link placed at the name is never followed; a replacement is written beside the target
// and renamed over it, which swaps the name itself instead of writing through a link.
import { randomBytes } from 'node:crypto';
import {
  lstat,
  mkdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';

export { isEexist } from './writeTarget';

export type WriteMode = 'new' | 'replace';

export interface AssetFs {
  writeFile: (
    path: string,
    bytes: Uint8Array,
    mode: WriteMode,
  ) => Promise<void>;
  /** lstat semantics: a dangling link exists. */
  exists: (path: string) => Promise<boolean>;
  realpath: (path: string) => Promise<string>;
  mkdirp: (path: string) => Promise<void>;
}

async function replaceFile(path: string, bytes: Uint8Array): Promise<void> {
  const slash = path.lastIndexOf('/');
  const tmp = `${path.slice(0, slash)}/.${path.slice(slash + 1)}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(tmp, bytes, { flag: 'wx' });
  try {
    await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

export function nodeAssetFs(): AssetFs {
  return {
    writeFile: (path, bytes, mode) =>
      mode === 'new'
        ? writeFile(path, bytes, { flag: 'wx' })
        : replaceFile(path, bytes),
    exists: (path) =>
      lstat(path).then(
        () => true,
        () => false,
      ),
    realpath: (path) => realpath(path),
    mkdirp: async (path) => {
      await mkdir(path, { recursive: true });
    },
  };
}
