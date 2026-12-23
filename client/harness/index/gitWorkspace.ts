import { worktrees } from '../git/codeReview';
import { run, GitError } from './gitRun';
import { gitOperation, operationInfo } from './gitOperations';
import {
  mkdir,
  rmdir,
  readFile,
  realpath,
  stat,
  rename,
  writeFile,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import {
  GitRequest,
  type GitResult,
} from '../../../shared/harness/gitWorkspace';

export function remoteInfo(url: string) {
  const m =
    /^(?:https?:\/\/(?:[^/@]+@)?|ssh:\/\/(?:[\w.-]+@)?|[\w.-]+@)([\w.-]+)[:/](.+)$/i.exec(
      url,
    );
  const host = m?.[1]?.toLowerCase();
  const repo = m?.[2]?.replace(/\/$/, '').replace(/\.git$/i, '');
  return {
    host: host ?? (url ? 'Other remote' : 'Local only'),
    github:
      host === 'github.com' &&
      repo &&
      /^[a-z0-9-]+\/[\w.-]+$/i.test(repo) &&
      !repo.endsWith('/..') &&
      !repo.endsWith('/.')
        ? repo
        : undefined,
  };
}
export function validClone(url: string) {
  if (/^[-]|(?:@|:\/\/)-|(?:^|\/)\.{1,2}(?:$|\/)/.test(url)) return false;
  return (
    /^(?:https:\/\/|ssh:\/\/(?:[\w.-]+@)?)[\w.-]+(?::\d+)?\/[\w./~-]+$/.test(
      url,
    ) || /^[\w.-]+@[\w.-]+:[\w./~-]+$/.test(url)
  );
}
const item = z.object({
  number: z.number(),
  title: z.string(),
  html_url: z.string(),
  body: z.string().nullish(),
  user: z.object({ login: z.string() }).nullable(),
  pull_request: z.unknown().optional(),
});
const prSchema = item.extend({
  head: z.object({ sha: z.string(), ref: z.string() }),
  base: z.object({ ref: z.string(), sha: z.string() }),
  state: z.string(),
  draft: z.boolean(),
  mergeable_state: z.string(),
  merged: z.boolean(),
});
const messages = z.array(
  z.object({
    user: z.object({ login: z.string() }).nullable(),
    body: z.string().nullish(),
    state: z.string().optional(),
    path: z.string().optional(),
    line: z.number().nullish(),
  }),
);
function diff(text: string) {
  let end = Math.min(text.length, 44000);
  while (Buffer.byteLength(JSON.stringify(text.slice(0, end))) > 47000)
    end = Math.floor(end * 0.8);
  return { diff: text.slice(0, end), truncated: end < text.length };
}
let writes = Promise.resolve();
// Include new documents before staging, but never map ignored or internal files.
// A GitHub link can point to a private repo the browser cannot authenticate to.
async function resolveBlob(cwd: string, href: string): Promise<GitResult> {
  const url = new URL(href);
  if (
    url.origin !== 'https://github.com' ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  )
    return {};
  const [, owner, repo, kind, ref, ...parts] = url.pathname
    .split('/')
    .map(decodeURIComponent);
  if (
    kind !== 'blob' ||
    !owner ||
    !repo ||
    !ref ||
    !parts.length ||
    !/^[a-z0-9-]+$/i.test(owner) ||
    !/^[\w.-]+$/.test(repo) ||
    [repo, ...parts].some(
      (p) => !p || p === '.' || p === '..' || /[\\/]/.test(p),
    )
  )
    return {};
  const file = parts.join('/');
  for (const dir of [cwd, join(cwd, repo)]) {
    try {
      if ((await realpath(dir)) !== dir) continue;
      const git = (...args: string[]) =>
        run(dir, 'git', ['--literal-pathspecs', ...args]);
      if ((await realpath(await git('rev-parse', '--show-toplevel'))) !== dir)
        continue;
      const origin = remoteInfo(
        await git('remote', 'get-url', 'origin'),
      ).github;
      if (origin?.toLowerCase() !== (owner + '/' + repo).toLowerCase())
        continue;
      const branch = await git('branch', '--show-current');
      // A permalink may refer to a commit the checkout has moved past.
      // Only substitute a local file if its bytes still match that revision.
      // Keep links to other branches, changed documents and unknown commits online.
      const pinned = branch !== ref;
      if (pinned && !/^[a-f0-9]{7,40}$/i.test(ref)) continue;
      const path = join(dir, file);
      if ((await realpath(path)) !== path || !(await stat(path)).isFile())
        continue;
      const files = await git(
        'ls-files',
        '-z',
        '--cached',
        '--others',
        '--exclude-standard',
        '--',
        file,
      );
      if (!files.split('\0').includes(file)) continue;
      if (pinned) {
        const commit = await git('rev-parse', '--verify', ref + '^{commit}');
        if (!commit.startsWith(ref.toLowerCase())) continue;
        const blob = await git('rev-parse', '--verify', commit + ':' + file);
        if (blob !== (await git('hash-object', '--no-filters', '--', file)))
          continue;
      }
      return { path };
    } catch {
      /* No matching local checkout. Keep the web destination. */
    }
  }
  return {};
}

export async function gitWorkspace(
  raw: unknown,
  stateDir = join(homedir(), '.ugly-code'),
): Promise<GitResult> {
  try {
    const q = GitRequest.parse(raw);
    if (q.op === 'operate') return await gitOperation(q);
    const file = join(stateDir, 'repositories.json');
    async function saved() {
      try {
        return z
          .array(z.string())
          .parse(JSON.parse(await readFile(file, 'utf8')));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw e;
      }
    }
    if (q.op === 'list') return { paths: await saved() };
    async function save(path: string, remove = false) {
      const update = writes.then(async () => {
        const paths = (await saved()).filter((p) => p !== path);
        if (!remove) paths.unshift(path);
        await mkdir(stateDir, { recursive: true });
        await writeFile(file + '.tmp', JSON.stringify(paths), { mode: 0o600 });
        await rename(file + '.tmp', file);
      });
      writes = update.catch(() => undefined);
      await update;
      return { path };
    }
    if (q.op === 'remove') return await save(q.path, true);
    const cwd = await realpath(q.path);
    if (q.op === 'resolveBlob') return await resolveBlob(cwd, q.url);
    const git = (...args: string[]) =>
      run(cwd, 'git', ['-c', 'protocol.ext.allow=never', ...args]);
    if (q.op === 'clone') {
      if (!validClone(q.url))
        throw new GitError(
          'Use an HTTPS or SSH URL without embedded credentials.',
        );
      const path = join(cwd, q.name);
      await mkdir(path).catch(() => {
        throw new GitError('Choose a new directory name in a writable folder.');
      });
      await git(
        '-c',
        'core.hooksPath=/dev/null',
        'clone',
        ...(q.branch ? ['--branch', q.branch] : []),
        '--',
        q.url,
        path,
      ).catch(async (e: unknown) => {
        await rmdir(path).catch(() => undefined);
        throw e;
      });
      return await save(path);
    }
    const path = await realpath(await git('rev-parse', '--show-toplevel'));
    if (q.op === 'save') return await save(path);
    if (q.op === 'history') {
      const log = await git('log', '-40', '--format=%H %s');
      return {
        items: log.split('\n').map((s, i) => ({
          number: i,
          title: s.slice(41, 260),
          sha: s.slice(0, 40),
        })),
      };
    }
    if (q.op === 'changes' || q.op === 'commit')
      return diff(
        await git(
          ...(q.op === 'commit'
            ? ['show', '--format=', q.sha]
            : ['diff', 'HEAD']),
          '--no-ext-diff',
          '--no-textconv',
          '--',
        ),
      );
    const names = (await git('remote')).split('\n').filter(Boolean);
    const selectedRemote =
      q.remote ?? (names.includes('origin') ? 'origin' : names.at(0));
    async function remoteByName(name: string) {
      if (!names.includes(name))
        throw new GitError(
          'The configured remote changed. Refresh the repository.',
        );
      return remoteInfo(
        await git('remote', 'get-url', '--', name).catch(() => ''),
      );
    }
    const info = selectedRemote
      ? await remoteByName(selectedRemote)
      : remoteInfo('');
    if (q.op === 'inspect') {
      const remotes = [];
      for (const name of names)
        remotes.push({
          name,
          ...(name === selectedRemote ? info : await remoteByName(name)),
        });
      const [branch, status, branches, trees] = await Promise.all([
        git('branch', '--show-current'),
        git('status', '--short'),
        git('branch', '-a'),
        git('worktree', 'list', '--porcelain', '-z'),
      ]);
      return {
        path,
        ...info,
        selectedRemote,
        remotes,
        ...(await operationInfo(path)),
        branch: branch || (await git('rev-parse', '--short', 'HEAD')),
        status: status.slice(0, 6000),
        branches: branches.slice(0, 4000),
        worktrees: worktrees(trees).slice(0, 100),
      };
    }
    if (!selectedRemote || !info.github)
      throw new GitError('This checkout has no supported GitHub remote.');
    const github = info.github;
    if ('github' in q && q.github !== github)
      throw new GitError(
        'The GitHub remote changed. Refresh the repository before continuing.',
      );
    const api = async (
      endpoint: string,
      method = 'GET',
      input?: unknown,
      repo = github,
    ): Promise<unknown> =>
      JSON.parse(
        await run(
          path,
          'gh',
          [
            'api',
            '--hostname',
            'github.com',
            '-X',
            method,
            endpoint.startsWith('/')
              ? endpoint
              : 'repos/' + repo + '/' + endpoint,
            ...(input ? ['--input', '-'] : []),
          ],
          input,
        ),
      ) as unknown;
    if (q.op === 'issues' || q.op === 'pulls') {
      const rows = z.array(item).parse(await api(q.op + '?per_page=50'));
      return {
        items: rows
          .filter((r) => !r.pull_request)
          .map((r) => ({
            number: r.number,
            title: r.title.slice(0, 240),
            url: r.html_url,
          })),
      };
    }
    if (q.op === 'compare' || q.op === 'create') {
      const source = q.headRemote ? await remoteByName(q.headRemote) : info;
      if (!source.github || source.github !== (q.headGithub ?? github))
        throw new GitError(
          'The GitHub head remote changed. Refresh before continuing.',
        );
      const headRepo = source.github;
      const fork = headRepo.toLowerCase() !== github.toLowerCase();
      if (fork) {
        // GitHub can resolve a SHA through any fork in a network. Verify
        // that the configured branches belong to the selected repositories.
        const network = async (repo: string) => {
          const identity = z
            .object({
              id: z.number(),
              full_name: z.string(),
              source: z.object({ id: z.number() }).optional(),
            })
            .parse(await api('/repos/' + repo));
          if (identity.full_name.toLowerCase() !== repo.toLowerCase())
            throw new GitError(
              'A GitHub repository moved. Update the remote and refresh.',
            );
          return identity.source?.id ?? identity.id;
        };
        const [a, b] = await Promise.all([network(github), network(headRepo)]);
        if (a !== b)
          throw new GitError('Choose a fork of the selected base repository.');
      }
      if (!fork && q.base === q.branch)
        throw new GitError('Choose a different base branch.');
      const revision = async (branch: string, repo: string) => {
        await git('check-ref-format', 'refs/heads/' + branch);
        const ref = z.object({
          object: z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/) }),
        });
        return ref.parse(
          await api(
            'git/ref/heads/' +
              branch.split('/').map(encodeURIComponent).join('/'),
            'GET',
            undefined,
            repo,
          ),
        ).object.sha;
      };
      const [head, baseSha, local, current] = await Promise.all([
        revision(q.branch, headRepo),
        revision(q.base, github),
        git('rev-parse', 'HEAD'),
        git('branch', '--show-current'),
      ]);
      if (current !== q.branch || local !== head)
        throw new GitError(
          'Push the current branch to this repository and refresh before opening a pull request.',
        );
      const user = z
        .object({ login: z.string() })
        .parse(await api('/user')).login;
      if (q.op === 'compare') {
        const patch = await run(path, 'gh', [
          'api',
          '--hostname',
          'github.com',
          'repos/' + github + '/compare/' + baseSha + '...' + head,
          '-H',
          'Accept: application/vnd.github.diff',
        ]);
        return {
          ...diff(patch),
          user,
          head,
          baseSha,
          base: q.base,
          branch: q.branch,
        };
      }
      if (head !== q.head || baseSha !== q.expectedBaseSha)
        throw new GitError(
          'The pull request branches changed. Preview the latest diff before creating the pull request.',
        );
      if (q.expectedUser !== user)
        throw new GitError(
          'The authenticated GitHub account changed. Preview again before continuing.',
        );
      const [owner, repoName] = headRepo.split('/');
      const created = item.parse(
        await api('pulls', 'POST', {
          title: q.title,
          body: q.body,
          ...(fork
            ? { head: owner + ':' + q.branch, head_repo: repoName }
            : { head: q.branch }),
          base: q.base,
          draft: q.draft,
        }),
      );
      return { url: created.html_url };
    }
    if (!('number' in q)) throw new GitError('Unknown operation');
    const issue = 'issues/' + String(q.number);
    const pull = 'pulls/' + String(q.number);
    if (q.op === 'comment') {
      await api(issue + '/comments', 'POST', { body: q.body });
      return {};
    }
    async function discussion(endpoint: string) {
      return messages
        .parse(await api(endpoint))
        .map((c) =>
          [c.user?.login, c.state, c.path, c.line, c.body]
            .filter(Boolean)
            .join(' · '),
        )
        .join('\n\n')
        .slice(0, 2200);
    }
    if (q.op === 'issue') {
      const row = item.parse(await api(issue));
      return {
        title: row.title,
        body: row.body?.slice(0, 3000),
        url: row.html_url,
        discussion: await discussion(issue + '/comments'),
      };
    }
    const pr = prSchema.parse(await api(pull));
    if (q.op === 'pull') {
      const [patch, thread, reviews, lines, user, checks] = await Promise.all([
        run(path, 'gh', [
          'api',
          '--hostname',
          'github.com',
          'repos/' + github + '/' + pull,
          '-H',
          'Accept: application/vnd.github.diff',
        ]),
        discussion(issue + '/comments'),
        discussion(pull + '/reviews'),
        discussion(pull + '/comments'),
        api('/user'),
        api('commits/' + pr.head.sha + '/check-runs').catch(() => null),
      ]);
      const latest = prSchema.parse(await api(pull));
      if (
        pr.head.sha !== latest.head.sha ||
        pr.base.sha !== latest.base.sha ||
        pr.base.ref !== latest.base.ref
      )
        throw new GitError(
          'The pull request changed during loading. Refresh to review the latest diff.',
        );
      const runs = z
        .object({
          check_runs: z.array(
            z.object({
              name: z.string(),
              status: z.string(),
              conclusion: z.string().nullable(),
            }),
          ),
        })
        .safeParse(checks);
      return {
        ...diff(patch),
        title: pr.title,
        url: pr.html_url,
        body: pr.body?.slice(0, 2000),
        head: pr.head.sha,
        base: pr.base.ref,
        baseSha: pr.base.sha,
        branch: pr.head.ref,
        user: z.object({ login: z.string() }).parse(user).login,
        state: [
          pr.merged ? 'Merged' : pr.draft ? 'Draft' : pr.state,
          pr.mergeable_state,
          runs.success
            ? runs.data.check_runs
                .map((c) => c.name + ' ' + (c.conclusion ?? c.status))
                .join(', ')
                .slice(0, 1000)
            : 'Checks unavailable',
        ]
          .filter(Boolean)
          .join(' · '),
        discussion: [thread, reviews, lines].filter(Boolean).join('\n\n'),
      };
    }
    if (
      !('head' in q) ||
      pr.head.sha !== q.head ||
      pr.base.ref !== q.expectedBase ||
      pr.base.sha !== q.expectedBaseSha
    )
      throw new GitError(
        'The pull request changed. Refresh and review the new commit.',
      );
    if (
      q.expectedUser !==
      z.object({ login: z.string() }).parse(await api('/user')).login
    )
      throw new GitError(
        'The authenticated GitHub account changed. Refresh before continuing.',
      );
    if (q.op === 'worktree') {
      await git(
        'fetch',
        '--no-tags',
        '--no-recurse-submodules',
        '--',
        selectedRemote,
        'refs/pull/' + String(q.number) + '/head',
      );
      if ((await git('rev-parse', 'FETCH_HEAD')) !== q.head)
        throw new GitError(
          'Fetched commit differs from the reviewed commit. Refresh the pull request.',
        );
      const dir = join(
        stateDir,
        'worktrees',
        info.github,
        'pr-' + String(q.number) + '-' + q.head.slice(0, 10),
      );
      await git(
        '-c',
        'core.hooksPath=/dev/null',
        'worktree',
        'add',
        '--detach',
        dir,
        q.head,
      );
      return await save(dir);
    }
    if (pr.state !== 'open') throw new GitError('This pull request is closed.');
    if (q.op === 'review')
      await api(pull + '/reviews', 'POST', {
        body: q.body,
        event: q.event,
        commit_id: q.head,
        comments: q.comments,
      });
    if (q.op === 'merge') {
      if (pr.draft || pr.mergeable_state !== 'clean')
        throw new GitError(
          'Wait for GitHub to report a clean, ready pull request.',
        );
      const result = await api(pull + '/merge', 'PUT', {
        sha: q.head,
        merge_method: q.method,
      });
      z.object({ merged: z.literal(true) }).parse(result);
    }
    return {};
  } catch (e) {
    return {
      error:
        e instanceof GitError
          ? e.message
          : 'Unable to complete this request. Check the folder or refresh the repository.',
    };
  }
}
