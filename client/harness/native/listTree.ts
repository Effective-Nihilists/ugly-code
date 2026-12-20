// One folder of the Code tree (desktop page) or of a phone's file list (harness-index
// task): the same ignore list as FilePanel, folders first, then by name.
import type { CodeFs } from './readCodeFile';

const IGNORED = new Set([
  '.git',
  'node_modules',
  '.next',
  'dist',
  '.turbo',
  '.cache',
  '.DS_Store',
]);

export interface TreeEntry {
  name: string;
  path: string;
  isDir: boolean;
}

export async function listTree(
  fs: Pick<CodeFs, 'readdir'>,
  dir: string,
): Promise<TreeEntry[]> {
  const ents = await fs.readdir(dir);
  return ents
    .filter((e) => !IGNORED.has(e.name))
    .map((e) => ({
      name: e.name,
      path: `${dir}/${e.name}`,
      isDir: e.isDirectory,
    }))
    .sort((a, b) =>
      a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1,
    );
}
