import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  gitWorkspace,
  remoteInfo,
  validClone,
} from '../../../client/harness/index/gitWorkspace';

const gh = vi.hoisted(() =>
  vi.fn<(args: string[], input?: unknown) => string>(),
);
vi.mock('../../../client/harness/index/gitRun', async (importActual) => {
  const original =
    await importActual<typeof import('../../../client/harness/index/gitRun')>();
  return {
    ...original,
    run: async (cwd: string, cmd: string, args: string[], input?: unknown) => {
      if (cmd === 'gh') return gh(args, input);
      if (args.includes('fetch')) return ''; // Test supplies FETCH_HEAD locally.
      if (args.includes('clone')) throw new Error('No network in tests');
      return original.run(cwd, cmd, args, input);
    },
  };
});

let root: string, path: string, head: string;
const github = 'example/widget';
const expectedBase = 'main';
const expectedUser = 'reviewer';
const expectedBaseSha = 'a'.repeat(40);
const git = (...args: string[]) =>
  execFileSync(
    'git',
    ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', ...args],
    { cwd: path, encoding: 'utf8' },
  ).trimEnd();
const request = (action: Record<string, unknown>) =>
  gitWorkspace({ path, ...action }, join(root, 'state'));
const pull = () => ({
  number: 42,
  head,
  expectedBase,
  expectedBaseSha,
  expectedUser,
  github,
});
const row = () => ({
  number: 42,
  title: 'Fix the widget',
  html_url: 'https://github.com/example/widget/pull/42',
  user: { login: 'user' },
  head: { sha: head, ref: 'feature' },
  base: { ref: 'main', sha: expectedBaseSha },
  state: 'open',
  draft: false,
  mergeable_state: 'clean',
  merged: false,
});
function fixture(overrides: Record<string, unknown> = {}) {
  git('remote', 'add', 'origin', 'git@github.com:' + github + '.git');
  gh.mockImplementation((args) => {
    if (args.includes('/user')) return JSON.stringify({ login: expectedUser });
    if (args.includes('POST')) return '{}';
    if (args.includes('PUT')) return '{"merged":true}';
    if (args.includes('repos/' + github + '/pulls/42'))
      return JSON.stringify({ ...row(), ...overrides });
    return '[]';
  });
}
beforeEach(async () => {
  gh.mockReset();
  root = await realpath(await mkdtemp(join(tmpdir(), 'ugly-code-git-')));
  path = join(root, 'repo');
  await mkdir(path);
  git('init', '--initial-branch=main');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Git Test');
  await writeFile(join(path, 'hello'), 'first\n');
  git('add', 'hello');
  git('commit', '-m', 'First commit');
  head = git('rev-parse', 'HEAD');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('repository workspace', () => {
  it('deduplicates nested folders, preserves distinct worktrees, and leaves the checkout on removal', async () => {
    const nested = join(path, 'nested');
    await mkdir(nested);
    const second = join(root, 'second');
    git('worktree', 'add', '--detach', second, 'HEAD');
    expect(
      (await request({ op: 'inspect' })).worktrees?.map((t) => t.root),
    ).toEqual([path, second]);
    await Promise.all([
      request({ op: 'save', path: nested }),
      request({ op: 'save' }),
      request({ op: 'save', path: second }),
    ]);
    expect((await request({ op: 'list' })).paths?.sort()).toEqual(
      [path, second].sort(),
    );
    await request({ op: 'remove' });
    expect((await request({ op: 'list' })).paths).toEqual([second]);
    expect(git('rev-parse', 'HEAD')).toBe(head);
  });
  it('offers local GitHub documents from the matching checkout before and after staging', async () => {
    fixture();
    const url = 'https://github.com/example/widget/blob/main/hello';
    const resolve = (href: string) => request({ op: 'resolveBlob', url: href });
    expect((await resolve(url)).path).toBe(join(path, 'hello'));
    await writeFile(join(path, 'plan.md'), 'Draft');
    await writeFile(join(path, '.gitignore'), 'private.md\n');
    await writeFile(join(path, 'private.md'), 'Private');
    const draft = url.replace('hello', 'plan.md');
    expect((await resolve(draft)).path).toBe(join(path, 'plan.md'));
    git('add', 'plan.md');
    expect((await resolve(draft)).path).toBe(join(path, 'plan.md'));
    for (const href of [
      url.replace('example', 'other'),
      url.replace('main', 'other'),
      url.replace('hello', '.git/config'),
      url.replace('hello', 'private.md'),
      url.replace('hello', '..%2Fsecret'),
      url.replace('github.com', 'example.com'),
    ]) {
      expect((await resolve(href)).path).toBeUndefined();
    }
  });
  it('opens a pinned GitHub document from a child repo only for an exact local match', async () => {
    fixture();
    const dir = join(root, 'widget');
    git('worktree', 'add', '--detach', dir, 'HEAD');
    const resolve = (ref: string) =>
      request({
        op: 'resolveBlob',
        path: root,
        url: 'https://github.com/example/widget/blob/' + ref + '/hello',
      });
    const local = join(dir, 'hello');
    expect((await resolve(head.slice(0, 8))).path).toBe(local);
    expect((await resolve(head)).path).toBe(local);
    expect((await resolve('deadbee')).path).toBeUndefined();
    await writeFile(local, 'new version');
    expect((await resolve(head)).path).toBeUndefined();
  });

  it('loads a local checkout, tracked changes and commit patches', async () => {
    await writeFile(join(path, 'hello'), 'next\n');
    expect(await request({ op: 'inspect' })).toMatchObject({
      branch: 'main',
      host: 'Local only',
      status: ' M hello',
    });
    expect((await request({ op: 'changes' })).diff).toContain('+next');
    expect((await request({ op: 'history' })).items?.[0]?.sha).toBe(head);
    expect((await request({ op: 'commit', sha: head })).diff).toContain(
      '+first',
    );
  });
  it('rejects transport and destination confusion before running clone', async () => {
    for (const url of [
      'https://user:secret@example.org/a',
      'file:///private',
      '-x',
      'ext::cmd',
      'git@-host:x',
      'ssh://git@-host/a',
    ])
      expect(validClone(url)).toBe(false);
    for (const url of [
      'git@github.com:a/b.git',
      'ssh://git@example.org:2222/p/r',
      'https://example.org/p/r',
    ])
      expect(validClone(url)).toBe(true);
    expect(
      (
        await request({
          op: 'clone',
          path: root,
          name: 'repo',
          url: 'https://example.org/p/r',
        })
      ).error,
    ).toMatch(/new directory/);
    expect(git('rev-parse', 'HEAD')).toBe(head);
  });
  it('identifies github remotes without returning credentials or allowing relative API paths', () => {
    expect(
      remoteInfo('https://user:secret@github.com/example/widget.git'),
    ).toEqual({ host: 'github.com', github });
    expect(remoteInfo('git@github.com:example/..').github).toBeUndefined();
    expect(
      remoteInfo('git@other.example.com:example/widget.git').github,
    ).toBeUndefined();
  });
  it('posts a review with the reviewed head and inline comments via stdin', async () => {
    fixture();
    const comments = [
      { path: 'hello', side: 'RIGHT', line: 1, body: 'Private draft' },
    ];
    expect(
      await request({
        ...pull(),
        op: 'review',
        event: 'COMMENT',
        body: 'Review',
        comments,
      }),
    ).toEqual({});
    expect(gh).toHaveBeenCalledWith(
      expect.arrayContaining([
        'POST',
        'repos/' + github + '/pulls/42/reviews',
        '--input',
        '-',
      ]),
      { event: 'COMMENT', commit_id: head, body: 'Review', comments },
    );
  });
  it('rejects stale revisions, target changes and switched accounts without writing', async () => {
    fixture();
    for (const change of [
      { head: 'b'.repeat(40) },
      { expectedBase: 'other' },
      { expectedBaseSha: 'b'.repeat(40) },
      { expectedUser: 'other' },
      { github: 'other/fork' },
    ]) {
      expect(
        (await request({ ...pull(), ...change, op: 'merge', method: 'squash' }))
          .error,
      ).toContain('changed');
      expect(
        (
          await request({
            ...pull(),
            ...change,
            op: 'review',
            event: 'APPROVE',
            comments: [],
            body: '',
          })
        ).error,
      ).toContain('changed');
    }
    expect(gh.mock.calls.every(([args]) => args.includes('GET'))).toBe(true);
  });
  it('guards against merging a blocked pull request', async () => {
    fixture({ mergeable_state: 'blocked' });
    expect(
      (await request({ ...pull(), op: 'merge', method: 'squash' })).error,
    ).toMatch(/ready/);
    expect(gh.mock.calls.every(([args]) => args.includes('GET'))).toBe(true);
  });
  it('passes a SHA precondition to the merge endpoint', async () => {
    fixture();
    expect(await request({ ...pull(), op: 'merge', method: 'rebase' })).toEqual(
      {},
    );
    expect(gh).toHaveBeenCalledWith(
      expect.arrayContaining(['PUT', 'repos/' + github + '/pulls/42/merge']),
      { sha: head, merge_method: 'rebase' },
    );
  });
  it('opens an isolated worktree only at the reviewed commit', async () => {
    fixture();
    const fetched = join(path, '.git', 'FETCH_HEAD');
    await writeFile(fetched, expectedBaseSha + '\t\tPR\n');
    expect((await request({ ...pull(), op: 'worktree' })).error).toMatch(
      /differs/,
    );
    await writeFile(fetched, head + '\t\tPR\n');
    const result = await request({ ...pull(), op: 'worktree' });
    expect(result.error).toBeUndefined();
    expect(result.path).toContain('/worktrees/' + github + '/pr-42-');
    expect(await request({ op: 'inspect', path: result.path })).toMatchObject({
      head,
    });
    expect(git('branch', '--show-current')).toBe('main');
  });
  it('never returns a patch paired with a stale head', async () => {
    fixture();
    let reads = 0;
    gh.mockImplementation((args) => {
      if (args.includes('-H')) return 'changed';
      if (args.includes('repos/' + github + '/pulls/42')) {
        const data = row();
        if (reads++) data.head.sha = 'c'.repeat(40);
        return JSON.stringify(data);
      }
      return '[]';
    });
    expect((await request({ op: 'pull', number: 42 })).error).toMatch(
      /changed during loading/,
    );
  });
  it('previews immutable revisions and verifies both branches before publishing', async () => {
    fixture();
    const base = 'release/v1';
    const branch = 'main';
    const patch = 'diff --git a/hello b/hello';
    const endpoint = 'repos/' + github + '/';
    gh.mockImplementation((args) => {
      if (args.includes('/user'))
        return JSON.stringify({ login: expectedUser });
      if (args.includes(endpoint + 'git/ref/heads/' + branch))
        return JSON.stringify({ object: { sha: head } });
      if (args.includes(endpoint + 'git/ref/heads/' + base))
        return JSON.stringify({ object: { sha: expectedBaseSha } });
      if (
        args.includes(endpoint + 'compare/' + expectedBaseSha + '...' + head) &&
        args.includes('Accept: application/vnd.github.diff')
      )
        return patch;
      if (args.includes('POST')) return JSON.stringify(row());
      throw new Error('Unexpected endpoint');
    });
    expect(
      await request({ op: 'compare', github, base, branch }),
    ).toMatchObject({
      head,
      baseSha: expectedBaseSha,
      base,
      branch,
      diff: patch,
      truncated: false,
    });
    const create = {
      op: 'create',
      expectedUser,
      github,
      base,
      branch,
      head,
      expectedBaseSha,
      title: 'Feature',
      body: 'Summary',
      draft: true,
    };
    expect((await request({ ...create, head: 'c'.repeat(40) })).error).toMatch(
      /changed/,
    );
    expect(
      (await request({ ...create, expectedBaseSha: 'c'.repeat(40) })).error,
    ).toMatch(/changed/);
    expect(gh.mock.calls.some(([args]) => args.includes('POST'))).toBe(false);
    expect(await request(create)).toEqual({ url: row().html_url });
    expect(gh).toHaveBeenCalledWith(
      expect.arrayContaining(['POST', endpoint + 'pulls']),
      { title: 'Feature', body: 'Summary', draft: true, base, head: branch },
    );
  });
  it('picks a configured remote for reads and never returns credentials', async () => {
    fixture();
    git(
      'remote',
      'add',
      'upstream',
      'https://secret@github.com/other/widget.git',
    );
    const inspected = await request({ op: 'inspect', remote: 'upstream' });
    expect(inspected).toMatchObject({
      selectedRemote: 'upstream',
      github: 'other/widget',
      remotes: [
        { name: 'origin', github },
        { name: 'upstream', github: 'other/widget' },
      ],
    });
    expect(JSON.stringify(inspected)).not.toContain('secret');
    expect((await request({ op: 'inspect' })).selectedRemote).toBe('origin');
    await request({ op: 'pulls', remote: 'upstream' });
    expect(gh).toHaveBeenCalledWith(
      expect.arrayContaining(['repos/other/widget/pulls?per_page=50']),
      undefined,
    );
    git('remote', 'remove', 'upstream');
    expect((await request({ op: 'pulls', remote: 'upstream' })).error).toMatch(
      /changed/,
    );
  });
  it('compares and publishes the selected fork with equal branch names, guarding account, remotes and ancestry', async () => {
    fixture();
    const baseRepo = 'upstream/project';
    git('remote', 'add', 'upstream', 'git@github.com:' + baseRepo + '.git');
    const comparison = {
      remote: 'upstream',
      github: baseRepo,
      headRemote: 'origin',
      headGithub: github,
      branch: 'main',
      base: 'main',
    };
    let sourceId = 1;
    gh.mockImplementation((args) => {
      if (args.includes('/user'))
        return JSON.stringify({ login: expectedUser });
      if (args.includes('/repos/' + github))
        return JSON.stringify({
          id: 2,
          source: { id: sourceId },
          full_name: github,
        });
      if (args.includes('/repos/' + baseRepo))
        return JSON.stringify({ id: 1, full_name: baseRepo });
      if (args.includes('repos/' + github + '/git/ref/heads/main'))
        return JSON.stringify({ object: { sha: head } });
      if (args.includes('repos/' + baseRepo + '/git/ref/heads/main'))
        return JSON.stringify({ object: { sha: expectedBaseSha } });
      if (
        args.includes(
          'repos/' + baseRepo + '/compare/' + expectedBaseSha + '...' + head,
        )
      )
        return 'patch';
      if (args.includes('POST')) return JSON.stringify(row());
      throw new Error('Unexpected endpoint');
    });
    expect(await request({ op: 'compare', ...comparison })).toMatchObject({
      user: expectedUser,
      head,
      baseSha: expectedBaseSha,
      diff: 'patch',
    });
    const create = {
      op: 'create',
      ...comparison,
      expectedUser,
      head,
      expectedBaseSha,
      title: 'Update',
      body: 'Body',
      draft: true,
    };
    expect(
      (await request({ ...create, expectedUser: 'somebody' })).error,
    ).toMatch(/account changed/);
    expect(
      (await request({ ...create, headGithub: 'other/fork' })).error,
    ).toMatch(/remote changed/);
    sourceId = 3;
    expect((await request(create)).error).toMatch(/fork/);
    expect(gh.mock.calls.some(([args]) => args.includes('POST'))).toBe(false);
    sourceId = 1;
    expect(await request(create)).toEqual({ url: row().html_url });
    expect(gh).toHaveBeenCalledWith(
      expect.arrayContaining(['POST', 'repos/' + baseRepo + '/pulls']),
      {
        title: 'Update',
        body: 'Body',
        draft: true,
        base: 'main',
        head: 'example:main',
        head_repo: 'widget',
      },
    );
  });
  it('does not leak raw gh failures', async () => {
    fixture();
    gh.mockImplementation(() => {
      throw new Error('secret');
    });
    expect((await request({ op: 'pulls' })).error).not.toContain('secret');
  });
});
