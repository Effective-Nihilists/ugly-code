// What a session changed, found from its whole transcript and git: real repos, and
// transcripts shaped like the real ones (compacted, sub-agents, shell writes, commits).
import type { ChangesSource } from '../../../client/harness/ui/sources';
import {
  sourceChanges,
  reviewedCommit,
  filePatches,
} from '../../../client/harness/ui/sourceChanges';
import { codeReview } from '../../../client/harness/git/codeReview';
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createNodeUglyNative } from 'ugly-app/native';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  fitDiff,
  handleDiff,
  handleRepos,
} from '../../../client/harness/git/changesQueries';
import {
  claudeTranscripts,
  mayCommit,
  mayWrite,
  readEvidence,
} from '../../../client/harness/index/sessionEvidence';
import { findSessionWork } from '../../../client/harness/index/sessionWork';
import {
  createWorkReader,
  handleSessionWork,
  workReply,
} from '../../../client/harness/index/sessionWorkQueries';
import { parseUnifiedDiff } from '../../../client/harness/ui/diffModel';
import {
  changesEmptyText,
  codeEmptyText,
  codeListNote,
  withSessionWork,
} from '../../../client/harness/ui/sessionWorkModel';

const SID = '11111111-2222-4333-8444-555555555555';
const dirs: string[] = [];
let saved: unknown;
beforeAll(() => {
  saved = (globalThis as { UglyNative?: unknown }).UglyNative;
  (globalThis as { UglyNative?: unknown }).UglyNative = createNodeUglyNative();
});
afterAll(() => {
  (globalThis as { UglyNative?: unknown }).UglyNative = saved;
});
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function base(): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'ugly-code-work-')));
  dirs.push(d);
  return d;
}
function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}
function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
/** A repo whose first commit is a day old, before any session here. */
function mkRepo(dir: string, files: Record<string, string>): string {
  mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 't@example.com');
  sh(dir, 'config', 'user.name', 'T');
  for (const [f, t] of Object.entries(files)) put(join(dir, f), t);
  sh(dir, 'add', '-A');
  const old = new Date(Date.now() - 86_400_000).toISOString();
  execFileSync('git', ['commit', '-q', '-m', 'init'], {
    cwd: dir,
    env: { ...process.env, GIT_AUTHOR_DATE: old, GIT_COMMITTER_DATE: old },
  });
  return dir;
}

/** Writes a transcript as Claude Code does; `run` really runs the command. */
class Script {
  private n = 0;
  readonly main: string;
  constructor(
    readonly config: string,
    readonly cwd: string,
  ) {
    this.main = join(config, 'projects', 'slug', `${SID}.jsonl`);
    put(this.main, '');
  }
  private add(file: string, rec: object): void {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(rec)}\n`);
  }
  tool(
    name: string,
    input: object,
    work: () => string = () => 'ok',
    o: { sub?: string; error?: boolean } = {},
  ): void {
    const id = `toolu_${++this.n}`;
    const file =
      o.sub === undefined
        ? this.main
        : join(this.config, 'projects', 'slug', SID, 'subagents', o.sub);
    this.add(file, {
      type: 'assistant',
      timestamp: new Date().toISOString(),
      cwd: this.cwd,
      message: { content: [{ type: 'tool_use', id, name, input }] },
    });
    const out = work();
    this.add(file, {
      type: 'user',
      timestamp: new Date().toISOString(),
      cwd: this.cwd,
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: id,
            content: out,
            ...(o.error === true ? { is_error: true } : {}),
          },
        ],
      },
    });
  }
  run(command: string, o: { sub?: string } = {}): void {
    this.tool(
      'Bash',
      { command },
      () =>
        execFileSync('bash', ['-c', command], {
          cwd: this.cwd,
          encoding: 'utf8',
        }),
      o,
    );
  }
  compact(): void {
    this.add(this.main, { type: 'system', subtype: 'compact_boundary' });
  }
  reader() {
    return createWorkReader({
      home: '/nohome',
      configDir: () => this.config,
      codexPaths: () => Promise.resolve([]),
      now: () => ++this.n * 1e6, // never fresh: every call reads again
    });
  }
}

const names = (paths: string[], root: string): string[] =>
  paths.map((p) => p.replace(`${root}/`, '')).sort();

/** The files the Changes tab lists for the session, per repo, with their labels. */
async function changesOf(s: Script): Promise<string[]> {
  const read = s.reader();
  const repos = await handleRepos(
    { cwd: s.cwd, paths: [], sessionId: SID },
    read,
  );
  if ('error' in repos) throw new Error(repos.error);
  const roots =
    repos.kind === 'single'
      ? [repos.root]
      : repos.repos.filter((r) => r.touched > 0).map((r) => r.root);
  const out: string[] = [];
  for (const root of roots) {
    const d = await handleDiff(
      {
        cwd: root,
        sessionId: SID,
        scope: { kind: 'written', paths: [] },
        sessionCwd: s.cwd,
      },
      read,
    );
    if ('error' in d || d.diff === null) throw new Error('no diff');
    for (const f of parseUnifiedDiff(d.diff))
      out.push(
        `${join(root, f.path)}${d.committed?.includes(f.path) === true ? ' committed' : ''}`,
      );
  }
  return names(out, s.cwd);
}

describe('a session in a folder of repos that committed as it went', () => {
  it('Code and Changes list the same files, with edits before a compaction, shell writes, sub-agents and commits', async () => {
    const b = base();
    const app = mkRepo(join(b, 'w', 'app'), { 'a.ts': 'a\n', 'z.ts': 'z\n' });
    const web = mkRepo(join(b, 'w', 'web'), { 'w.ts': 'w\n' });
    mkRepo(join(b, 'w', 'other'), { 'o.ts': 'o\n' });
    const s = new Script(join(b, 'cfg'), join(b, 'w'));
    s.tool('Edit', { file_path: join(app, 'a.ts') }, () => {
      put(join(app, 'a.ts'), 'a2\n');
      return 'ok';
    });
    s.run(`cd app && git commit -qam "Fix the a" && git log -1 --oneline`);
    s.compact();
    // Only shell from here on, as after the real session's compaction.
    s.run(`cat > web/new.ts <<'EOF'\nexport const n = 1;\nEOF`);
    s.run(`cd web && git add new.ts && git commit -m "Add n"`);
    s.run(`echo more > web/draft.ts`);
    s.run(`cd app && sed -i.bak s/z/y/ z.ts && rm z.ts.bak`, {
      sub: 'agent-1.jsonl',
    });
    s.run('ls app web other && cat other/o.ts');
    // Someone else, meanwhile.
    put(join(b, 'w', 'other', 'o.ts'), 'theirs\n');
    put(join(app, 'theirs.ts'), 'theirs\n');
    sh(app, 'add', 'theirs.ts');
    sh(app, 'commit', '-q', '-m', 'Not ours');
    put(join(web, 'w.ts'), 'theirs too\n');

    const r = await handleSessionWork(
      { cwd: s.cwd, sessionId: SID },
      s.reader(),
    );
    if ('error' in r) throw new Error(r.error);
    const code = withSessionWork([], r, s.cwd);
    const want = ['app/a.ts', 'app/z.ts', 'web/draft.ts', 'web/new.ts'];
    expect(
      names(
        code.map((a) => a.path),
        s.cwd,
      ),
    ).toEqual(want);
    expect(code.find((a) => a.path.endsWith('web/new.ts'))?.change).toBe('new');
    expect(await changesOf(s)).toEqual([
      'app/a.ts committed',
      'app/z.ts',
      'web/draft.ts',
      'web/new.ts committed',
    ]);
  });

  it('a committed file changed again shows both changes and can still be committed', async () => {
    const b = base();
    const app = mkRepo(join(b, 'w', 'app'), { 'a.ts': 'one\n' });
    const s = new Script(join(b, 'cfg'), join(b, 'w'));
    s.run(`echo two > app/a.ts && cd app && git commit -qam "Two"`);
    s.run(`echo three > app/a.ts`);
    const read = s.reader();
    const d = await handleDiff(
      {
        cwd: app,
        sessionId: SID,
        scope: { kind: 'written', paths: [] },
        sessionCwd: s.cwd,
      },
      read,
    );
    expect(d).toMatchObject({ committed: [] });
    if ('error' in d) throw new Error(d.error);
    expect(d.diff).toContain('-one');
    expect(d.diff).toContain('+three');
    expect(d.diff).not.toContain('two');
  });

  it('work in a removed worktree, rebased onto main, shows in the main checkout once', async () => {
    const b = base();
    const app = mkRepo(join(b, 'w', 'app'), { 'a.ts': 'a\n', 'm.ts': 'm\n' });
    const s = new Script(join(b, 'cfg'), join(b, 'w'));
    const wt = join(b, 'w', '.worktrees', 'app', 'task');
    s.run(`cd app && git worktree add -q --detach ../.worktrees/app/task main`);
    s.tool('Write', { file_path: join(wt, 'src', 'x.ts') }, () => {
      put(join(wt, 'src', 'x.ts'), 'x\n');
      return 'ok';
    });
    s.run(`cd ${wt} && git add src && git commit -m "Add x"`);
    // main moves on, so the push needs a rebase: a new id, the same author time.
    put(join(app, 'm.ts'), 'm2\n');
    sh(app, 'commit', '-qam', 'Someone else');
    s.run(
      `cd ${wt} && git rebase -q main && git -C ${app} merge -q --ff-only $(git rev-parse HEAD)`,
    );
    s.run(
      `cd app && git worktree remove --force ../.worktrees/app/task && rm -rf ../.worktrees`,
    );
    const r = await handleSessionWork(
      { cwd: s.cwd, sessionId: SID },
      s.reader(),
    );
    if ('error' in r) throw new Error(r.error);
    expect(r.files).toEqual([
      { path: join(app, 'src/x.ts'), change: 'new', committed: true },
    ]);
    expect(r.absent).toEqual([]);
    expect(r.moved).toEqual([[join(wt, 'src/x.ts'), join(app, 'src/x.ts')]]);
    expect(await changesOf(s)).toEqual(['app/src/x.ts committed']);
  });

  it('deleted files are counted, not listed in Code, and shown in Changes; a file put back is in neither', async () => {
    const b = base();
    mkRepo(join(b, 'w', 'app'), { 'gone.ts': 'g\n', 'back.ts': 'b\n' });
    const s = new Script(join(b, 'cfg'), join(b, 'w'));
    s.run(
      `cd app && git rm -q gone.ts back.ts && git commit -qm "Clear it out"`,
    );
    s.run(`cd app && echo b > back.ts && git add . && git commit -qm "Undo b"`);
    const r = await handleSessionWork(
      { cwd: s.cwd, sessionId: SID },
      s.reader(),
    );
    if ('error' in r) throw new Error(r.error);
    expect(r.files).toEqual([]);
    expect(r.absentInside).toBe(1);
    expect(codeEmptyText(r, s.cwd)).toBe(
      'This session changed 1 file that is not in this folder now. See Changes.',
    );
    expect(await changesOf(s)).toEqual(['app/gone.ts committed']);
  });

  it('a dirty file the session only read, or that was dirty before it began, is not claimed', async () => {
    const b = base();
    const app = mkRepo(join(b, 'w', 'app'), { 'a.ts': 'a\n', 'c.ts': 'c\n' });
    put(join(app, 'a.ts'), 'theirs\n');
    put(join(app, 'c.ts'), 'before\n');
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(join(app, 'c.ts'), old, old);
    const s = new Script(join(b, 'cfg'), join(b, 'w'));
    s.run(`cat app/a.ts > /dev/null; git -C app diff --stat -- a.ts`);
    s.run(`echo '# notes on app/c.ts' > ${join(b, 'notes.md')} && true c.ts`);
    const r = await handleSessionWork(
      { cwd: s.cwd, sessionId: SID },
      s.reader(),
    );
    if ('error' in r) throw new Error(r.error);
    expect(r.files.filter((f) => f.path.startsWith(app))).toEqual([]);
    expect(r.commands).toBe(2);
  });
});

describe('a session inside one repo', () => {
  it('shows an edit the user committed, and leaves a failed edit out', async () => {
    const b = base();
    const app = mkRepo(join(b, 'app'), { 'a.ts': 'a\n', 'f.ts': 'f\n' });
    const s = new Script(join(b, 'cfg'), app);
    s.tool('Edit', { file_path: join(app, 'a.ts') }, () => {
      put(join(app, 'a.ts'), 'a2\n');
      return 'ok';
    });
    s.tool('Edit', { file_path: join(app, 'f.ts') }, () => 'no match', {
      error: true,
    });
    sh(app, 'commit', '-qam', 'By the Commit button');
    expect(await changesOf(s)).toEqual(['a.ts committed']);
    const w = await s.reader()(app, SID);
    expect(w.files.map((f) => f.path)).toEqual([join(app, 'a.ts')]);
  });
});

describe('reading the transcripts', () => {
  it('reads only what was appended since the last call', async () => {
    const b = base();
    const s = new Script(join(b, 'cfg'), b);
    s.tool('Write', { file_path: join(b, 'one.ts') });
    const paths = await claudeTranscripts(s.config, SID);
    expect([...(await readEvidence(paths)).edits.keys()]).toEqual([
      join(b, 'one.ts'),
    ]);
    // A line written in two halves is read once it is whole.
    const line = JSON.stringify({
      type: 'assistant',
      timestamp: new Date().toISOString(),
      cwd: b,
      message: {
        content: [
          {
            type: 'tool_use',
            id: 't9',
            name: 'Write',
            input: { file_path: join(b, 'twó.ts') },
          },
        ],
      },
    });
    appendFileSync(s.main, line.slice(0, 90));
    expect((await readEvidence(paths)).edits.size).toBe(1);
    appendFileSync(s.main, `${line.slice(90)}\n`);
    expect([...(await readEvidence(paths)).edits.keys()]).toEqual([
      join(b, 'one.ts'),
      join(b, 'twó.ts'),
    ]);
  });

  it('a Codex rollout: a patch, a shell write and a commit', async () => {
    const b = base();
    const app = mkRepo(join(b, 'app'), { 'a.ts': 'a\n', 'b.ts': 'b\n' });
    const roll = join(b, 'rollout.jsonl');
    const add = (type: string, payload: object): void => {
      appendFileSync(
        roll,
        `${JSON.stringify({ timestamp: new Date().toISOString(), type, payload })}\n`,
      );
    };
    const call = (id: string, name: string, args: object, out: string) => {
      add('response_item', {
        type: 'function_call',
        call_id: id,
        name,
        arguments: JSON.stringify(args),
      });
      add('response_item', {
        type: 'function_call_output',
        call_id: id,
        output: out,
      });
    };
    add('session_meta', { id: SID, cwd: app });
    add('response_item', {
      type: 'custom_tool_call',
      call_id: 'p1',
      name: 'apply_patch',
      input:
        '*** Begin Patch\n*** Update File: a.ts\n@@\n-a\n+a2\n*** End Patch',
    });
    put(join(app, 'a.ts'), 'a2\n');
    add('response_item', {
      type: 'custom_tool_call_output',
      call_id: 'p1',
      output: 'Done!',
    });
    put(join(app, 'b.ts'), 'b2\n');
    call('c1', 'exec_command', { cmd: 'echo b2 > b.ts' }, '');
    sh(app, 'add', 'a.ts');
    call(
      'c2',
      'exec_command',
      { cmd: 'git commit -m "Change a"' },
      sh(app, 'commit', '-m', 'Change a'),
    );
    const w = await findSessionWork(app, await readEvidence([roll]), '/nohome');
    expect(w.files).toEqual([
      { path: join(app, 'a.ts'), change: 'edited', committed: true },
      { path: join(app, 'b.ts'), change: 'edited', committed: false },
    ]);
  });

  it('knows which commands may write or commit', () => {
    for (const c of [
      'cat > a.ts <<EOF\nx\nEOF',
      'sed -i "" s/a/b/ x',
      'mv a b',
      "python3 -c \"open('x', 'w').write(1)\"",
      'npx prettier --write src',
    ])
      expect(mayWrite(c), c).toBe(true);
    for (const c of [
      'ls 2>&1',
      'grep x y 2>/dev/null',
      'git status',
      'cat a.ts | head',
    ])
      expect(mayWrite(c), c).toBe(false);
    expect(mayCommit('cd x && git commit -m y')).toBe(true);
    expect(mayCommit('git log')).toBe(false);
  });
});

describe('what the tabs say', () => {
  const none = {
    files: [],
    filesOmitted: 0,
    moved: [],
    absent: [],
    absentInside: 0,
    commands: 0,
  };
  it('"Nothing has changed yet" only when nothing can have', () => {
    expect(codeEmptyText(none, '/w')).toContain('Nothing has changed yet');
    expect(codeEmptyText({ ...none, commands: 3 }, '/w')).toBe(
      'No file changes found for this session. It ran 3 commands, and a file changed only by a command can be missing here. Switch to All files to read the project.',
    );
    expect(codeEmptyText(undefined, '/w')).toContain('Looking');
    expect(codeEmptyText(null, '/w')).toContain('Could not read');
    expect(
      codeEmptyText(
        {
          ...none,
          files: [{ path: '/x/a', change: 'new', committed: false }],
        },
        '/w',
      ),
    ).toContain('1 file, all outside this folder');
    expect(changesEmptyText(none, false, 'Codex')).toBe(
      'Codex has not changed any files yet.',
    );
    expect(
      changesEmptyText({ ...none, commands: 1 }, false, 'Claude'),
    ).toContain('It ran 1 command,');
  });

  it('a chat path from a removed worktree is listed where the file is now', () => {
    const asset = {
      path: '/w/.worktrees/app/t/a.ts',
      kind: 'code' as const,
      change: 'edited' as const,
      insideRepo: true,
      turn: 2,
    };
    const work = {
      ...none,
      files: [{ path: '/w/app/a.ts', change: 'new' as const, committed: true }],
      moved: [['/w/.worktrees/app/t/a.ts', '/w/app/a.ts'] as [string, string]],
      absent: ['/w/app/gone.ts'],
      absentInside: 1,
    };
    expect(
      withSessionWork(
        [asset, { ...asset, path: '/w/app/gone.ts' }],
        work,
        '/w',
      ),
    ).toEqual([{ ...asset, path: '/w/app/a.ts', change: 'new' }]);
    expect(codeListNote(work)).toBe(
      '1 file it changed is not here now, such as deleted ones. See Changes.',
    );
    expect(codeListNote(none)).toBeNull();
  });

  it('a long list is cut to the size asked for, and says so', () => {
    const files = Array.from({ length: 500 }, (_, i) => ({
      path: `/w/${'d'.repeat(60)}/${i}.ts`,
      change: 'edited' as const,
      committed: true,
    }));
    const r = workReply(
      {
        files,
        absent: ['/w/x', '/elsewhere/y'],
        moved: new Map(),
        repos: [],
        uncommitted: new Map(),
        commands: 1,
      },
      '/w',
      10_000,
    );
    expect(JSON.stringify(r).length).toBeLessThan(14_000);
    expect(r.files.length + r.filesOmitted).toBe(500);
    expect(r.filesOmitted).toBeGreaterThan(0);
    expect(r.absentInside).toBe(1);
  });

  it('a diff that is too long keeps every file and drops the longest ones lines', () => {
    const file = (n: string, lines: number) =>
      `diff --git a/${n} b/${n}\ndeleted file mode 100644\n--- a/${n}\n+++ /dev/null\n@@ -1,${lines} +0,0 @@\n${'-x\n'.repeat(lines)}`;
    const d = file('a', 3) + file('big', 5000) + file('c', 3);
    const r = fitDiff(d, 2000);
    expect(r.truncated).toBe(true);
    const files = parseUnifiedDiff(r.diff);
    expect(files.map((f) => [f.path, f.removed])).toEqual([
      ['a', 3],
      ['big', 0],
      ['c', 3],
    ]);
    expect(fitDiff(d)).toEqual({ diff: d });
  });
});

describe('session Code history', () => {
  it('groups worktrees, tracks separate commits and reads the selected tree without checkout', async () => {
    const b = base(),
      cwd = join(b, 'workspace');
    const app = mkRepo(join(cwd, 'app'), { 'a.ts': 'base\n' });
    const wt = join(cwd, '.worktrees', 'app', 'editing');
    sh(app, 'worktree', 'add', '--detach', '-q', wt);
    const session = new Script(join(b, 'cfg'), cwd);
    session.run(
      `cd ${wt} && echo first > a.ts && git commit -am "First change"`,
    );
    const sha = sh(wt, 'rev-parse', 'HEAD').trim();
    session.run(
      `cd ${wt} && echo second > a.ts && git commit -am "Second change"`,
    );
    put(join(wt, 'a.ts'), 'unsaved\n');
    put(join(app, 'a.ts'), 'theirs\n');
    const read = session.reader();
    const result = await codeReview(
      {
        kind: 'projects',
        cwd,
        sessionId: SID,
        roots: [app, wt],
        written: [join(wt, 'a.ts')],
      },
      read,
    );
    if (result.kind !== 'projects') throw new Error(JSON.stringify(result));
    expect(result.projects).toHaveLength(1);
    const project = result.projects[0];
    expect(project.active).toBe(wt);
    expect(project.trees.map((t) => t.root)).toEqual([app, wt]);
    expect(project.commits.map((c) => c.subject).sort()).toEqual([
      'First change',
      'Second change',
    ]);
    const limited = await codeReview(
      { kind: 'projects', cwd, sessionId: SID, roots: [app, wt], written: [] },
      read,
      async (root) => root === wt,
    );
    expect(limited).toMatchObject({
      kind: 'projects',
      projects: [{ root: wt, active: wt, trees: [{ root: wt }] }],
    });
    expect(JSON.stringify(limited)).not.toContain(app);
    const log = await codeReview({ kind: 'log', cwd: wt, skip: 0 }, read);
    if (log.kind !== 'log') throw new Error('Expected log');
    expect(log.commits.map((c) => c.subject)).toEqual([
      'Second change',
      'First change',
      'init',
    ]);
    expect(
      await codeReview({ kind: 'tree', cwd: app, sha, path: '' }, read),
    ).toEqual({
      kind: 'tree',
      entries: [{ name: 'a.ts', isDir: false, path: join(app, 'a.ts') }],
    });
    expect(
      await codeReview({ kind: 'blob', cwd: app, sha, path: 'a.ts' }, read),
    ).toEqual({ kind: 'blob', text: 'first\n' });
    expect(
      await codeReview({ kind: 'blob', cwd: app, sha, path: '../a.ts' }, read),
    ).toHaveProperty('error');
    const diff = await handleDiff({
      cwd: wt,
      sessionId: SID,
      scope: { kind: 'uncommitted' },
    });
    if ('error' in diff) throw new Error(diff.error);
    expect(diff.diff).toContain('-second\n+unsaved');
    expect(sh(app, 'diff')).toContain('+theirs');
  });
  it('marks replacement lines and trailing deletions independently of the git patch', () => {
    const diff =
      'diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -2,5 +2,3 @@\n-old\n-more\n+new\n same\n last\n-removed\n';
    const [patch] = filePatches(diff);
    expect(patch.raw).toBe(diff);
    expect(sourceChanges(patch.file)).toEqual({
      added: [2],
      removed: [2, 5],
      jumps: [2, 5],
    });
  });
});

it('rechecks only the selected patches before a commit', async () => {
  const diff =
    'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new\n';
  let latest = diff.replace('+new', '+concurrent');
  const calls: string[][] = [];
  const source: ChangesSource = {
    turns: async () => [],
    commits: async () => [],
    repos: async () => ({ kind: 'single', root: '/app' }),
    diff: async () => ({ diff: latest, truncated: false }),
    commit: async (_, paths) => {
      calls.push(paths);
      return { ok: true, out: 'ok' };
    },
  };
  const guarded = reviewedCommit(source, filePatches(diff));
  expect((await guarded.commit('/app', ['a'], 'save')).ok).toBe(false);
  expect(calls).toEqual([]);
  latest = diff + 'diff --git a/b b/b\n--- a/b\n+++ b/b\n@@ -1 +1 @@\n-z\n+q\n';
  expect((await guarded.commit('/app', ['a'], 'save')).ok).toBe(true);
  expect(calls).toEqual([['a']]);
});
