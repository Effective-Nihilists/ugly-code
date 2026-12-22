import { realpath } from 'node:fs/promises';
import type { GitOperation } from '../../../shared/harness/gitOperations';
import type { GitResult } from '../../../shared/harness/gitWorkspace';
import { run } from './gitRun';

const git = (path: string, ...args: string[]) => run(path, 'git', args);

// Keep names literal, including spaces and newlines. Split a rename into
// its deletion and addition so both can be selected for an exact commit.
async function dirtyPaths(path: string) {
  const status = await git(
    path,
    'status',
    '--porcelain=v1',
    '--no-renames',
    '-z',
    '--untracked-files=all',
  );
  const paths: string[] = [];
  let bytes = 0;
  for (const entry of status.split('\0')) {
    if (!entry) continue;
    const file = entry.slice(3);
    bytes += Buffer.byteLength(JSON.stringify(file));
    if (bytes > 16000 || paths.length >= 200) break;
    if (!file.endsWith('/')) paths.push(file);
  }
  return { paths, dirty: !!status };
}

export async function operationInfo(path: string) {
  const [head, remotes, changes] = await Promise.all([
    git(path, 'rev-parse', '--verify', 'HEAD').catch(() => 'unborn'),
    git(path, 'remote'),
    dirtyPaths(path),
  ]);
  const names = remotes.split('\n');
  return {
    head,
    remote: names.includes('origin') ? 'origin' : names[0],
    paths: changes.paths,
  };
}

export async function gitOperation(q: GitOperation): Promise<GitResult> {
  const path = await realpath(q.path);
  const root = await realpath(await git(path, 'rev-parse', '--show-toplevel'));
  if (path !== root)
    return { error: 'Open the repository root before making changes.' };
  const [branch, info] = await Promise.all([
    git(path, 'branch', '--show-current'),
    operationInfo(path),
  ]);
  const detached = !branch;
  const current = branch || (await git(path, 'rev-parse', '--short', 'HEAD'));
  if (current !== q.branch || q.head !== info.head)
    return {
      error: 'The checkout changed. Refresh and review the new revision.',
    };
  const remote = q.remote;
  const target = q.target;
  switch (q.operation) {
    case 'fetch':
    case 'push':
    case 'pull': {
      if (
        !remote ||
        remote.startsWith('-') ||
        !(await git(path, 'remote')).split('\n').includes(remote)
      )
        return { error: 'Refresh to check the remote.' };
      if (q.operation === 'fetch') {
        await git(path, 'fetch', '--', remote);
        break;
      }
      if (detached || info.head === 'unborn')
        return { error: 'Choose a branch with commits first.' };
      if (q.operation === 'pull') {
        if ((await dirtyPaths(path)).dirty)
          return { error: 'Commit your changes before pulling.' };
        await git(
          path,
          'pull',
          '--ff-only',
          '--no-rebase',
          '--',
          remote,
          'refs/heads/' + branch,
        );
      } else {
        await git(
          path,
          '-c',
          'push.followTags=false',
          'push',
          '--no-force',
          '--',
          remote,
          q.head + ':refs/heads/' + branch,
        );
      }
      break;
    }
    case 'switch':
    case 'create': {
      if (!target || target.startsWith('-') || target === 'HEAD')
        return { error: 'Choose a valid branch name.' };
      await git(path, 'check-ref-format', 'refs/heads/' + target);
      if ((await dirtyPaths(path)).dirty)
        return { error: 'Commit your changes before switching branches.' };
      if (q.operation === 'switch') {
        await git(path, 'show-ref', '--verify', 'refs/heads/' + target);
        await git(
          path,
          'checkout',
          '--no-guess',
          '--no-overwrite-ignore',
          target,
          '--',
        );
      } else await git(path, 'checkout', '--no-overwrite-ignore', '-b', target);
      break;
    }
    case 'commit': {
      const files = q.paths;
      if (
        !files?.length ||
        !q.message ||
        files.some((f) => !info.paths.includes(f))
      )
        return { error: 'Refresh and select changed files to commit.' };
      // Avoid replacing a carefully staged version of a file with later edits.
      const entries = (
        await git(
          path,
          '--literal-pathspecs',
          'status',
          '--porcelain=v1',
          '--no-renames',
          '-z',
          '--untracked-files=all',
          '--',
          ...files,
        )
      )
        .split('\0')
        .filter(Boolean);
      if (
        entries.some(
          (entry) =>
            !entry.startsWith(' ') &&
            entry[1] !== ' ' &&
            !entry.startsWith('?? '),
        )
      )
        return {
          error:
            'Resolve conflicts and finish staging partially staged files before committing.',
        };
      const newFiles = entries
        .filter((entry) => entry.startsWith('?? '))
        .map((entry) => entry.slice(3));
      if (newFiles.some((file) => !files.includes(file)))
        return {
          error: 'File list changed. Refresh and select the files again.',
        };
      if (newFiles.length)
        await git(path, '--literal-pathspecs', 'add', '--', ...newFiles);
      await git(
        path,
        '--literal-pathspecs',
        'commit',
        '--only',
        '-m',
        q.message,
        '--',
        ...files,
      );
      break;
    }
  }
  return { path };
}
