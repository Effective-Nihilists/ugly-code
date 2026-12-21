// The files a session changed, committed or not: its edit tools' files, everything in
// the commits it made, and uncommitted files its shell commands wrote. Runs in the
// harness-index task, read-only. The Code tab's list and Changes' "This session" both
// come from here, so they agree.
//
// Commits carry no session id. One is the session's when its id was printed by one of
// the session's commands, or when it was authored while one of them ran and its subject
// is in that command. A rebase changes the id but keeps author time and subject, so
// those two are what identifies a commit here.
import { realpathSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import { gitOut, pool } from '../git/sessionRepos';
import {
  mayWrite,
  type SessionEvidence,
  type ShellCommand,
} from './sessionEvidence';

export interface WorkFile {
  path: string;
  change: 'new' | 'edited';
  /** Every change to it is in a commit. */
  committed: boolean;
}

/** One file's committed work in a repo: from the parent of `first` to `last`. */
export interface CommitSpan {
  first: string;
  last: string;
  isNew: boolean;
  deleted: boolean;
}

export interface RepoWork {
  /** The folder the work is shown under: the session's own checkout, else the main one. */
  home: string;
  committed: Map<string, CommitSpan>;
}

export interface SessionWork {
  /** Session-owned commits before collapsing per-file spans, including reverted edits. */
  history?: { home: string; sha: string; subject: string; date: string }[];
  checkouts?: string[];
  files: WorkFile[];
  /** Changed files that are not in this checkout now (deleted, or it is behind). */
  absent: string[];
  /** Raw path the agent named -> where the file is now (its worktree may be gone). */
  moved: Map<string, string>;
  repos: RepoWork[];
  /** Uncommitted files of the session, relative, by checkout. */
  uncommitted: Map<string, Set<string>>;
  /** Shell commands run, for the empty state's wording. */
  commands: number;
}

const GIT_MS = 15_000;
const LOG_MAX = 5000;
const SLACK_MS = 2000;
/** A command with no recorded result may have run on for this long. */
const OPEN_MS = 10 * 60_000;
const DIRS_MAX = 400;
const PARALLEL = 8;

interface Commit {
  sha: string;
  at: number;
  subject: string;
  committedAt: number;
  /** `old` / `now`: the file's blob ids before and after (all zeros: no file). */
  files: { status: string; rel: string; old: string; now: string }[];
}

const exists = (p: string): Promise<boolean> =>
  stat(p).then(
    () => true,
    () => false,
  );

const real = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

const US = '\x1f';
const RS = '\x1e';

export function parseLog(out: string): Commit[] {
  return out
    .split(RS)
    .slice(1)
    .flatMap((block) => {
      const [head = '', ...lines] = block.split('\n');
      const [sha = '', at = '', ct = '', subject = ''] = head.split(US);
      if (sha === '') return [];
      return [
        {
          sha,
          at: Number(at) * 1000,
          committedAt: Number(ct) * 1000,
          subject,
          files: lines.flatMap((l) => {
            // ":100644 100644 <old> <new> M<TAB>path"
            const tab = l.indexOf('\t');
            if (!l.startsWith(':') || tab < 0) return [];
            const [, , old = '', now = '', status = ''] = l
              .slice(0, tab)
              .split(' ');
            return [
              { status: status.slice(0, 1), rel: l.slice(tab + 1), old, now },
            ];
          }),
        },
      ];
    });
}

/** The commit ids git printed: "[main 1a2b3c4] Subject". */
export function printedShas(out: string): string[] {
  return [...out.matchAll(/^\[[^\]\n]*?\b([0-9a-f]{7,40})\] /gm)].map(
    (m) => m[1],
  );
}

const keyOf = (c: Pick<Commit, 'at' | 'subject'>): string =>
  `${c.at} ${c.subject}`;

/** The commits this session made, each once (a rebased copy replaces the original). */
export function ownCommits(
  commits: Commit[],
  commands: ShellCommand[],
  onMain: ReadonlySet<string>,
): Commit[] {
  const committing = commands.filter((c) => c.commits);
  const shas = committing.flatMap((c) => printedShas(c.out));
  const printed = (c: Commit): boolean => shas.some((s) => c.sha.startsWith(s));
  const keys = new Set(commits.filter(printed).map(keyOf));
  const best = new Map<string, Commit>();
  for (const c of commits) {
    const key = keyOf(c);
    const mine =
      keys.has(key) ||
      (c.subject !== '' &&
        committing.some(
          (k) =>
            c.at >= k.start - SLACK_MS &&
            c.at <= (k.end ?? k.start + OPEN_MS) + SLACK_MS,
        ) &&
        committing.some((k) => k.text.includes(c.subject)));
    if (!mine) continue;
    const had = best.get(key);
    const better =
      had === undefined ||
      (onMain.has(c.sha) !== onMain.has(had.sha)
        ? onMain.has(c.sha)
        : c.committedAt > had.committedAt);
    if (better) best.set(key, c);
  }
  const keep = new Set([...best.values()].map((c) => c.sha));
  return commits.filter((c) => keep.has(c.sha));
}

/** `commits` newest first, as git log gives them. A file that ended as it began is left out. */
export function spansOf(commits: Commit[]): Map<string, CommitSpan> {
  const out = new Map<string, CommitSpan>();
  const before = new Map<string, string>();
  const after = new Map<string, string>();
  for (const c of [...commits].reverse())
    for (const f of c.files) {
      const had = out.get(f.rel);
      if (had === undefined) before.set(f.rel, f.old);
      after.set(f.rel, f.now);
      out.set(f.rel, {
        first: had?.first ?? c.sha,
        isNew: had?.isNew ?? f.status === 'A',
        last: c.sha,
        deleted: f.status === 'D',
      });
    }
  for (const [rel, old] of before)
    if (old !== '' && old === after.get(rel)) out.delete(rel);
  return out;
}

const tokensOf = (text: string): Set<string> =>
  new Set(text.split(/[^\w@.+~/[\]()-]+|(?<![\w/])[()[\]]|[()[\]](?![\w/.])/));

// A script that writes files can name them anywhere; otherwise only the part of the
// command that writes counts, so a file that was merely read is not claimed.
const SCRIPT_WRITES =
  /write_text|write_bytes|writeFile|\bopen\([^)]*,\s*(?:mode\s*=\s*)?['"][wax]|--write\b|--fix\b|\bgit\b[^\n;|&]*\sapply\b|\bpatch\s/;

/** The names in a command that may be files it wrote. */
export function writtenTokens(text: string): Set<string> {
  if (SCRIPT_WRITES.test(text)) return tokensOf(text);
  const out = new Set<string>();
  for (const part of text.split(/&&|\|\||[;\n|]/))
    if (mayWrite(part)) for (const t of tokensOf(part)) out.add(t);
  return out;
}

/** The dirty files a session's commands name: by path, or by a name only one of them has. */
export function namedFiles(
  dirty: string[],
  root: string,
  texts: string[],
): Set<string> {
  const tokens = new Set<string>();
  for (const t of texts) for (const x of writtenTokens(t)) tokens.add(x);
  const byBase = new Map<string, number>();
  for (const d of dirty)
    byBase.set(basename(d), (byBase.get(basename(d)) ?? 0) + 1);
  const out = new Set<string>();
  for (const d of dirty) {
    const segs = d.split('/');
    let hit =
      tokens.has(d) ||
      tokens.has(`./${d}`) ||
      tokens.has(`${root}/${d}`) ||
      // Named from the folder that holds the repo.
      tokens.has(`${basename(root)}/${d}`);
    for (let i = 1; !hit && i < segs.length; i++) {
      const tail = segs.slice(i).join('/');
      if (segs.length - i === 1 && byBase.get(tail) !== 1) break;
      hit = tokens.has(tail) || tokens.has(`./${tail}`);
    }
    if (hit) out.add(d);
  }
  return out;
}

/** Folders a command names: `cd X`, `git -C X`, absolute paths, and paths from its own folder. */
export function commandDirs(c: ShellCommand, home: string): string[] {
  const out = c.cwd === '' ? [] : [c.cwd];
  const abs = (p: string): string | null => {
    const x = p
      .replace(/^["']|["']$/g, '')
      .replace(/^(~|\$HOME)(?=\/|$)/, home);
    if (x.includes('$')) return null;
    if (x.startsWith('/')) return join(x);
    return c.cwd === '' ? null : join(c.cwd, x);
  };
  for (const m of c.text.matchAll(
    /(?:\bcd|\s-C)\s+("[^"\n]+"|'[^'\n]+'|[^\s;&|)]+)/g,
  )) {
    const p = abs(m[1]);
    if (p !== null) out.push(p);
  }
  for (const m of c.text.matchAll(
    /(?:~|\$HOME|(?<![\w.$}*]))\/[\w.@+-]+(?:\/[\w.@+-]+)+/g,
  )) {
    const p = abs(m[0]);
    if (p !== null) out.push(p);
  }
  // After a `cd`, a relative path no longer starts at the command's folder.
  if (c.cwd !== '' && !/\bcd\s/.test(c.text))
    for (const m of c.text.matchAll(
      /(?<![\w./~$@-])(?:\.\/)?[\w@+-][\w.@+-]*(?:\/[\w.@+-]+)+/g,
    ))
      out.push(join(c.cwd, m[0]));
  return out;
}

/** Whether the session itself made this worktree, so everything in it is its own. */
export function madeWorktree(root: string, commands: ShellCommand[]): boolean {
  return commands.some((c) =>
    [...c.text.matchAll(/\bworktree\s+add\b([^\n;&|]*)/g)].some((m) =>
      m[1].split(/[\s"']+/).some((t) => {
        const tail = t.replace(/^(?:\.\.?\/)+/, '').replace(/^~/, '');
        return (
          tail.includes('/') &&
          (root === t || root.endsWith(`/${tail.replace(/^\//, '')}`))
        );
      }),
    ),
  );
}

export async function findSessionWork(
  cwd: string,
  ev: SessionEvidence,
  userHome: string,
): Promise<SessionWork> {
  const work: SessionWork = {
    files: [],
    absent: [],
    moved: new Map(),
    repos: [],
    uncommitted: new Map(),
    commands: ev.ran,
  };
  if (ev.edits.size === 0 && ev.commands.length === 0) return work;
  const git = (at: string, args: string[]): Promise<string | null> =>
    gitOut(at, ['-c', 'core.quotePath=false', ...args], GIT_MS);

  // ---- the checkouts it worked in ----
  const commonOf = new Map<string, string>(); // checkout -> its shared .git
  const topMemo = new Map<string, Promise<string | null>>();
  const topOf = async (path: string): Promise<string | null> => {
    let dir = path;
    while (!(await exists(dir))) {
      const up = dirname(dir);
      if (up === dir) return null;
      dir = up;
    }
    let p = topMemo.get(dir);
    if (p === undefined) {
      if (topMemo.size >= DIRS_MAX) return null;
      p = (async () => {
        const at = (await stat(dir)).isDirectory() ? dir : dirname(dir);
        const out = await git(at, [
          'rev-parse',
          '--path-format=absolute',
          '--show-toplevel',
          '--git-common-dir',
        ]);
        const [top, common] = (out ?? '').trim().split('\n');
        if (!top || !common) return null;
        commonOf.set(top, common);
        return top;
      })();
      topMemo.set(dir, p);
    }
    return p;
  };
  /** A path in a removed worktree: the repo is one its folders are named after. */
  const lostRepo = async (
    path: string,
  ): Promise<{ root: string; tail: string[] } | null> => {
    const segs = path.split('/').filter(Boolean);
    for (let i = segs.length - 2; i >= 0; i--) {
      const known = [...commonOf.keys()].find((r) => basename(r) === segs[i]);
      const beside = join(cwd, segs[i]);
      const root =
        known ?? ((await exists(join(beside, '.git'))) ? beside : undefined);
      if (root === undefined) continue;
      const top = await topOf(root);
      if (top !== null) return { root: top, tail: segs.slice(i + 1) };
    }
    return null;
  };

  const cwdTop = await topOf(cwd);
  const lost = new Set<string>();
  const dirs = new Set([
    ...[...ev.edits.keys()].map((p) => dirname(p)),
    ...ev.commands.flatMap((c) => commandDirs(c, userHome)),
  ]);
  await pool([...dirs], PARALLEL, async (d) => {
    if ((await topOf(d)) === null && d !== cwd) lost.add(d);
  });
  for (const d of lost) if (!(await exists(d))) await lostRepo(join(d, 'x'));

  /** The checkouts each command worked in. */
  const topsOf = new Map<ShellCommand, Set<string>>();
  for (const c of ev.commands) {
    const tops = new Set<string>();
    for (const d of commandDirs(c, userHome)) {
      const top = await topOf(d);
      if (top !== null) tops.add(top);
    }
    topsOf.set(c, tops);
  }

  const checkouts = new Map<string, string[]>(); // shared .git -> checkouts
  for (const [top, common] of commonOf)
    checkouts.set(common, [...(checkouts.get(common) ?? []), top]);

  work.checkouts = [...commonOf.keys()];
  const history: NonNullable<SessionWork['history']> = [];
  work.history = history;
  // ---- its commits, per repo ----
  const times = [
    ...ev.edits.values(),
    ...ev.commands.map((c) => c.start),
  ].filter((t) => t > 0);
  const since = Math.min(...times, Date.now()) - SLACK_MS;
  const homeOf = new Map<string, RepoWork>(); // by shared .git
  await Promise.all(
    [...checkouts].map(async ([common, tops]) => {
      const main = basename(common) === '.git' ? dirname(common) : tops[0];
      const home =
        cwdTop !== null && commonOf.get(cwdTop) === common ? cwdTop : main;
      const heads = (
        await Promise.all(
          tops.map((t) => git(t, ['rev-parse', '--verify', '-q', 'HEAD'])),
        )
      ).flatMap((h) => (h === null || h.trim() === '' ? [] : [h.trim()]));
      const sinceArg = `--since=${new Date(since).toISOString()}`;
      const log = await git(home, [
        'log',
        `--max-count=${LOG_MAX}`,
        '--no-merges',
        '--no-renames',
        '--root',
        '--raw',
        '--no-abbrev',
        sinceArg,
        `--format=${RS}%H${US}%at${US}%ct${US}%s`,
        '--exclude=refs/ugly-code/*',
        '--exclude=refs/stash',
        '--all',
        ...heads,
      ]);
      const mainRef = await git(home, [
        'rev-parse',
        '--verify',
        '-q',
        'refs/remotes/origin/HEAD',
      ]);
      const onMain = await git(home, [
        'rev-list',
        sinceArg,
        'HEAD',
        ...(mainRef !== null && mainRef.trim() !== '' ? [mainRef.trim()] : []),
      ]);
      const all = parseLog(log ?? '');
      const mainSet = new Set((onMain ?? '').split('\n').filter(Boolean));
      const own = ownCommits(all, ev.commands, mainSet);
      for (const c of own)
        history.push({
          home,
          sha: c.sha,
          subject: c.subject,
          date: new Date(c.committedAt).toISOString(),
        });
      const committed = spansOf(own);
      homeOf.set(common, { home, committed });

      // An edit committed by someone else (the user, the Commit button): the first
      // commit of that file after the edit is the one that took it.
      for (const [path, at] of ev.edits) {
        const top = tops.find((t) => real(path).startsWith(t + sep));
        if (top === undefined) continue;
        const rel = real(path).slice(top.length + 1);
        if (committed.has(rel)) continue;
        const c = [...all]
          .reverse()
          .find(
            (x) =>
              x.committedAt >= at - SLACK_MS &&
              mainSet.has(x.sha) &&
              x.files.some((f) => f.rel === rel),
          );
        const f = c?.files.find((x) => x.rel === rel);
        if (c !== undefined && f !== undefined)
          committed.set(rel, {
            first: c.sha,
            last: c.sha,
            isNew: f.status === 'A',
            deleted: f.status === 'D',
          });
      }
    }),
  );

  // ---- its uncommitted files, per checkout ----
  const untracked = new Set<string>();
  await Promise.all(
    [...commonOf.keys()].map(async (top) => {
      const out = await git(top, [
        'status',
        '--porcelain',
        '-z',
        '-uall',
        '--no-renames',
      ]);
      const entries = (out ?? '').split('\0').filter((l) => l.length > 3);
      if (entries.length === 0) return;
      const dirty = entries.map((l) => l.slice(3));
      const mine = new Set<string>();
      if (madeWorktree(top, ev.commands)) for (const d of dirty) mine.add(d);
      else {
        const texts = ev.commands
          .filter((c) => topsOf.get(c)?.has(top) === true)
          .map((c) => c.text);
        for (const d of namedFiles(dirty, top, texts)) {
          // Last written before the session began: only mentioned, not changed.
          const st = await stat(join(top, d)).catch(() => null);
          if (st === null || st.mtimeMs >= since) mine.add(d);
        }
        for (const p of ev.edits.keys()) {
          const rel = real(p).startsWith(top + sep)
            ? real(p).slice(top.length + 1)
            : null;
          if (rel !== null && dirty.includes(rel)) mine.add(rel);
        }
      }
      if (mine.size === 0) return;
      work.uncommitted.set(top, mine);
      for (const l of entries)
        if (l.startsWith('??') || l.startsWith('A'))
          untracked.add(join(top, l.slice(3)));
    }),
  );

  // ---- one list ----
  const files = new Map<string, WorkFile>();
  for (const [top, rels] of work.uncommitted)
    for (const rel of rels) {
      const path = join(top, rel);
      if (await exists(path))
        files.set(path, {
          path,
          change: untracked.has(path) ? 'new' : 'edited',
          committed: false,
        });
    }
  for (const [common, repo] of homeOf) {
    if (repo.committed.size > 0) work.repos.push(repo);
    const others = (checkouts.get(common) ?? []).filter((t) => t !== repo.home);
    for (const [rel, s] of repo.committed) {
      const inHome = join(repo.home, rel);
      let at: string | null = (await exists(inHome)) ? inHome : null;
      if (at === null && !s.deleted)
        for (const t of others)
          if (await exists(join(t, rel))) at = join(t, rel);
      if (at === null) work.absent.push(inHome);
      else if (!files.has(at))
        files.set(at, {
          path: at,
          change: s.isNew ? 'new' : 'edited',
          committed: true,
        });
    }
  }
  // Edit-tool files: under the committed copy when there is one.
  for (const raw of ev.edits.keys()) {
    let target: string | null = null;
    const top = (await exists(dirname(raw))) ? await topOf(dirname(raw)) : null;
    if (top !== null) {
      const abs = real(raw);
      const rel = abs.startsWith(top + sep) ? abs.slice(top.length + 1) : null;
      const repo = homeOf.get(commonOf.get(top) ?? '');
      const dirty =
        rel !== null && work.uncommitted.get(top)?.has(rel) === true;
      if (rel !== null && !dirty && repo?.committed.has(rel) === true)
        target = join(repo.home, rel);
    } else if (!(await exists(raw))) {
      const l = await lostRepo(raw);
      const repo =
        l === null ? undefined : homeOf.get(commonOf.get(l.root) ?? '');
      for (let i = 0; l !== null && repo && i < l.tail.length; i++) {
        const rel = l.tail.slice(i).join('/');
        if (repo.committed.has(rel) || (await exists(join(repo.home, rel)))) {
          target = join(repo.home, rel);
          break;
        }
      }
    }
    if (target !== null && target !== raw) work.moved.set(raw, target);
    const path = target ?? raw;
    if (files.has(path) || work.absent.includes(path)) continue;
    if (await exists(path))
      files.set(path, { path, change: 'edited', committed: false });
    else work.absent.push(path);
  }
  work.files = [...files.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
  return work;
}
