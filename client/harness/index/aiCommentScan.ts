// The scan behind the @ai tray: every open @ai comment in the session's repos, and who
// wrote it. Runs in the harness-index task (node). Read-only.
//
// Origins (planner's call 4): in a repo with turn snapshots, turn diffs decide
// `byAgent` / `inSessionChange`; the session's `agentPaths` (files written by tool calls)
// decide only in repos with no snapshots and for files outside any repo.
//
// Turn diffs: for each turn n, `git diff -U0 turn-n <end>` where <end> is `turn-n-end`
// when that ref exists, else the working tree (a running turn). The added lines of each
// file are collected as trimmed text. A comment counts as in a turn hunk when ANY of its
// raw lines (trimmed) equals an added line of the same file in ANY turn diff of the
// session, so a continuation the agent appended to the user's comment counts too. That maps an old hunk onto the comment's current line without line math.
// A file new in the working tree (untracked, so absent from `git diff <ref>`) and
// missing from the turn-n tree counts as wholly added.
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { codeBeforeOpener } from '../../../shared/harness/aiCommentEdits';
import {
  commentStyleFor,
  findAiComments,
} from '../../../shared/harness/aiComments';
import type {
  AiComment,
  AiOrigin,
  AiScan,
  AiScanRequest,
} from '../../../shared/harness/aiCommentSchemas';
import { git as rawGit } from '../../studio/agent/finish/gitExec';
import { listTurnSnapshots, turnEndRef, turnRef } from '../git/turnSnapshots';
import { discoverSessionRepos } from '../git/sessionRepos';
import type { AiInsertedRecord } from './aiInserted';

export const SCAN_TIMEOUT_MS = 10_000;
export const MAX_MATCHES = 500;
export const SCAN_PATHSPECS = [
  '.',
  ':!*.min.*',
  ':!**/vendor/**',
  ':!**/third_party/**',
  ':!**/pnpm-lock.yaml',
  ':!**/package-lock.json',
  ':!**/yarn.lock',
  ':!**/Cargo.lock',
  ':!**/poetry.lock',
];
/** The pathspec globs need a directory before `vendor`/the lockfile name, so root-level ones slip
 *  through git; the same exclusions are applied again here. Names are exact (clock.ts, block.tsx stay). */
const EXCLUDED =
  /(^|\/)(vendor|third_party)\/|(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|Cargo\.lock|poetry\.lock)$|\.min\./;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const BATCH = 100;

/** Every git call runs with quotePath off, so non-ASCII names print as themselves. */
const git = (cwd: string, args: string[]) =>
  rawGit(cwd, ['-c', 'core.quotePath=false', ...args]);

const UNKNOWN: AiOrigin = {
  kind: 'committed',
  author: 'unknown',
  at: 0,
  mine: false,
};

/** Decode a C-quoted git path (`"caf\303\251"`); git always quotes `"`, `\` and control characters. */
function unquoteC(q: string): string {
  const bytes: number[] = [];
  const body = q.slice(1, -1);
  const simple: Record<string, number> = {
    'n': 10,
    't': 9,
    'r': 13,
    'a': 7,
    'b': 8,
    'f': 12,
    'v': 11,
    '"': 34,
    '\\': 92,
  };
  for (let i = 0; i < body.length; i++) {
    const ch = body.charAt(i);
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch, 'utf8'));
      continue;
    }
    const oct = /^[0-7]{3}/.exec(body.slice(i + 1));
    if (oct) {
      bytes.push(parseInt(oct[0], 8));
      i += 3;
    } else {
      bytes.push(simple[body.charAt(i + 1)] ?? body.charCodeAt(i + 1));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

interface Ctx {
  agentSet: Set<string>;
  realCwd: string;
  r: AiScanRequest;
  inserted: AiInsertedRecord;
  now: () => number;
  deadline: number;
  out: AiComment[];
  errors: string[];
  state: { truncated: boolean; timedOut: boolean };
}

function expired(c: Ctx): boolean {
  if (c.now() >= c.deadline) c.state.timedOut = true;
  return c.state.timedOut;
}

const lit = (rel: string): string => `:(literal)${rel}`;
const chunks = <T>(a: T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n));
  return out;
};

interface RawComment {
  rel: string;
  abs: string;
  line: number;
  endLine: number;
  opener: AiComment['opener'];
  body: string;
  rawLines: string[];
  noEdit: boolean;
}

async function readComments(
  abs: string,
  rel: string,
): Promise<{ comments: RawComment[]; lines: string[] } | null> {
  try {
    if ((await stat(abs)).size > MAX_FILE_BYTES) return null;
    const text = await readFile(abs, 'utf8');
    const lines = text.split(/\r?\n/);
    const comments = findAiComments(text, abs).map((m) => ({
      rel,
      abs,
      line: m.line,
      endLine: m.endLine,
      opener: m.opener,
      body: m.body,
      rawLines: m.rawLines,
      // Code before the opener (maybe a string) or a file that cannot hold comments:
      // ugly-code never edits or removes it; the user does that in the file.
      noEdit:
        codeBeforeOpener(m.rawLines[0] ?? '') ||
        commentStyleFor(abs, lines, m.line) === 'none',
    }));
    return { comments, lines };
  } catch {
    return null;
  }
}

/** Added line ranges and added line texts per file from a `-U0` diff. */
function parseDiff(
  out: string,
): Map<string, { ranges: [number, number][]; added: Set<string> }> {
  const files = new Map<
    string,
    { ranges: [number, number][]; added: Set<string> }
  >();
  let cur: { ranges: [number, number][]; added: Set<string> } | null = null;
  let newNo = 0;
  for (const l of out.split('\n')) {
    if (l.startsWith('+++ ')) {
      let p = l.slice(4);
      p = p.startsWith('"')
        ? unquoteC(p.replace(/\t.*$/, ''))
        : p.replace(/\t.*$/, '');
      if (p.startsWith('b/')) {
        cur = { ranges: [], added: new Set() };
        files.set(p.slice(2), cur);
      } else cur = null;
      continue;
    }
    if (l.startsWith('--- ')) continue;
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (h) {
      newNo = Number(h[1]);
      const cnt = h.at(2);
      const n = cnt === undefined ? 1 : Number(cnt);
      if (cur && n > 0) cur.ranges.push([newNo, newNo + n - 1]);
      continue;
    }
    if (cur && l.startsWith('+'))
      cur.added.add(l.slice(1).replace(/\r$/, '').trim());
  }
  return files;
}

async function scanRepo(c: Ctx, root: string): Promise<void> {
  const g = await git(root, [
    'grep',
    '-l',
    '-z',
    '-I',
    '-F',
    '--untracked',
    '-e',
    '@ai',
    '--',
    ...SCAN_PATHSPECS,
  ]);
  if (g.code > 1) {
    c.errors.push(`${root}: ${g.stderr.trim()}`);
    return;
  }
  const rels = g.stdout
    .split('\0')
    .filter((s) => s !== '' && !EXCLUDED.test(s))
    .sort();
  const found: RawComment[] = [];
  const linesOf = new Map<string, string[]>();
  for (const rel of rels) {
    if (expired(c)) break;
    const f = await readComments(join(root, rel), rel);
    if (f === null || f.comments.length === 0) continue;
    linesOf.set(rel, f.lines);
    for (const m of f.comments) {
      if (c.out.length + found.length >= MAX_MATCHES) {
        c.state.truncated = true;
        break;
      }
      found.push(m);
    }
    if (c.state.truncated) break;
  }
  if (found.length === 0) return;
  const files = [...new Set(found.map((m) => m.rel))];
  const done = expired(c)
    ? null
    : await resolveOrigins(c, root, found, linesOf, files);
  // Out of time: keep the comments, but with origins that never start ticked.
  c.out.push(
    ...(done ?? found.map((m) => build(c, root, m, UNKNOWN, true, true))),
  );
}

function build(
  c: Ctx,
  root: string,
  m: RawComment,
  origin: AiOrigin,
  byAgent: boolean,
  inSessionChange: boolean,
): AiComment {
  const sessionForm =
    m.abs === c.realCwd || m.abs.startsWith(c.realCwd + sep)
      ? join(c.r.cwd, relative(c.realCwd, m.abs))
      : m.abs;
  return {
    absPath: m.abs,
    repo: root,
    relPath: m.rel,
    line: m.line,
    endLine: m.endLine,
    opener: m.opener,
    body: m.body,
    rawLines: m.rawLines,
    origin,
    byAgent,
    insertedHere:
      c.inserted.has(m.abs, m.body) || c.inserted.has(sessionForm, m.body),
    inSessionChange,
    ...(m.noEdit ? { noEdit: true } : {}),
  };
}

async function resolveOrigins(
  c: Ctx,
  root: string,
  found: RawComment[],
  linesOf: Map<string, string[]>,
  files: string[],
): Promise<AiComment[] | null> {
  const email = (await git(root, ['config', 'user.email'])).stdout
    .trim()
    .toLowerCase();
  const hasHead =
    (await git(root, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])).code ===
    0;

  // Uncommitted: added ranges against HEAD, plus untracked files, or everything on an unborn HEAD.
  const ranges = new Map<string, [number, number][]>();
  const tracked = new Set<string>();
  const headFailed = new Set<string>();
  if (hasHead) {
    for (const b of chunks(files, BATCH)) {
      if (expired(c)) return null;
      const d = await git(root, [
        'diff',
        '-U0',
        '--no-renames',
        'HEAD',
        '--',
        ...b.map(lit),
      ]);
      const t = await git(root, ['ls-files', '-z', '--', ...b.map(lit)]);
      if (d.code !== 0 || t.code !== 0) {
        c.errors.push(`${root}: git diff/ls-files against HEAD failed`);
        for (const f of b) headFailed.add(f);
        continue;
      }
      for (const [f, v] of parseDiff(d.stdout)) ranges.set(f, v.ranges);
      for (const f of t.stdout.split('\0')) if (f !== '') tracked.add(f);
    }
  }

  // Turn diffs.
  const turns = await listTurnSnapshots(root, c.r.sessionId);
  const hasSnapshots = turns.length > 0;
  // A turn with no snapshot here (it timed out) has no diff: its own written files stand in.
  const snapped = new Set(turns);
  const unsnappedWrites = new Set<string>();
  for (const t of c.r.turnPaths ?? [])
    if (!snapped.has(t.turn))
      for (const p of t.paths) {
        // Git reports real paths; the session may hold symlinked ones.
        unsnappedWrites.add(p);
        unsnappedWrites.add(await realpath(p).catch(() => p));
      }
  const turnAdded = new Map<string, Set<string>>();
  const turnFiles = new Set<string>();
  const turnFailed = new Set<string>();
  for (const n of turns) {
    if (expired(c)) return null;
    const endExists =
      (
        await git(root, [
          'rev-parse',
          '--verify',
          '-q',
          `${turnEndRef(c.r.sessionId, n)}^{commit}`,
        ])
      ).code === 0;
    const start = turnRef(c.r.sessionId, n);
    const end = endExists ? [turnEndRef(c.r.sessionId, n)] : [];
    for (const b of chunks(files, BATCH)) {
      if (expired(c)) return null;
      const d = await git(root, [
        'diff',
        '-U0',
        '--no-renames',
        start,
        ...end,
        '--',
        ...b.map(lit),
      ]);
      if (d.code !== 0) {
        c.errors.push(`${root}: git diff for turn ${n} failed`);
        for (const f of b) turnFailed.add(f);
        continue;
      }
      const parsed = parseDiff(d.stdout);
      for (const [f, v] of parsed) {
        turnFiles.add(f);
        const s = turnAdded.get(f) ?? new Set<string>();
        for (const t of v.added) s.add(t);
        turnAdded.set(f, s);
      }
      if (!endExists) {
        // Untracked new files are invisible to `git diff <ref>`: treat a file missing from the turn tree as wholly added.
        const inTree = await git(root, [
          'ls-tree',
          '-r',
          '--name-only',
          '-z',
          start,
          '--',
          ...b.map(lit),
        ]);
        if (inTree.code !== 0) {
          c.errors.push(`${root}: git ls-tree for turn ${n} failed`);
          for (const f of b) turnFailed.add(f);
          continue;
        }
        const had = new Set(inTree.stdout.split('\0'));
        for (const f of b) {
          if (had.has(f) || parsed.has(f)) continue;
          turnFiles.add(f);
          const s = turnAdded.get(f) ?? new Set<string>();
          for (const t of linesOf.get(f) ?? []) s.add(t.trim());
          turnAdded.set(f, s);
        }
      }
    }
  }

  // Any line of the comment (opener or continuation) inside an added range is uncommitted.
  const inRanges = (m: RawComment): boolean =>
    (ranges.get(m.rel) ?? []).some(([a, z]) => m.line <= z && m.endLine >= a);

  // One blame per file, with every committed comment as its own -L range (all its lines).
  const blamed = new Map<
    string,
    { author: string; mail: string; at: number } | 'uncommitted'
  >();
  const need = new Map<string, [number, number][]>();
  for (const m of found) {
    if (headFailed.has(m.rel)) continue;
    const uncommitted = !hasHead || !tracked.has(m.rel) || inRanges(m);
    if (uncommitted) continue;
    need.set(m.rel, [...(need.get(m.rel) ?? []), [m.line, m.endLine]]);
  }
  for (const [rel, spans] of need) {
    if (expired(c)) return null;
    const args = ['blame', '--porcelain'];
    for (const [a, z] of spans) args.push('-L', `${a},${z}`);
    const b = await git(root, [...args, '--', rel]);
    if (b.code !== 0) {
      c.errors.push(`${join(root, rel)}: git blame failed`);
      continue; // no entry: the comment gets the unknown, never-ticked origin
    }
    const info = new Map<
      string,
      { author?: string; mail?: string; at?: number }
    >();
    let sha = '';
    let finalNo = 0;
    for (const l of b.stdout.split('\n')) {
      const h = /^([0-9a-f]{40,64}) \d+ (\d+)/.exec(l);
      const g1 = h?.at(1);
      const g2 = h?.at(2);
      if (g1 !== undefined && g2 !== undefined) {
        sha = g1;
        finalNo = Number(g2);
        if (!info.has(sha)) info.set(sha, {});
        continue;
      }
      const cur = info.get(sha);
      if (cur === undefined) continue;
      if (l.startsWith('author ')) cur.author = l.slice(7);
      else if (l.startsWith('author-mail '))
        cur.mail = l.slice(12).replace(/^<|>$/g, '').trim().toLowerCase();
      else if (l.startsWith('author-time '))
        cur.at = Number(l.slice(12)) * 1000;
      else if (
        l.startsWith('\t') &&
        cur.author !== undefined &&
        cur.at !== undefined
      )
        blamed.set(
          `${rel}\0${finalNo}`,
          /^0+$/.test(sha)
            ? 'uncommitted'
            : { author: cur.author, mail: cur.mail ?? '', at: cur.at },
        );
    }
  }

  const done: AiComment[] = [];
  for (const m of found) {
    if (expired(c)) return null;
    // Every line is blamed: the comment is mine only if every line is.
    const bls = Array.from({ length: m.endLine - m.line + 1 }, (_, i) =>
      blamed.get(`${m.rel}\0${m.line + i}`),
    );
    const unc =
      !headFailed.has(m.rel) &&
      (bls.some((b) => b === 'uncommitted') ||
        !hasHead ||
        !tracked.has(m.rel) ||
        inRanges(m));
    let origin: AiOrigin;
    if (unc) origin = { kind: 'uncommitted' };
    else if (bls.some((b) => b === undefined || b === 'uncommitted'))
      origin = UNKNOWN;
    else {
      const known = bls.filter(
        (b): b is { author: string; mail: string; at: number } =>
          typeof b === 'object',
      );
      const isMine = (b: { mail: string }): boolean =>
        email !== '' && b.mail === email;
      // Show the first line that is not mine (if any), so the label names who else wrote it.
      const shown = known.find((b) => !isMine(b)) ?? known.at(0);
      origin =
        shown === undefined
          ? UNKNOWN
          : {
              kind: 'committed',
              author: shown.author,
              at: shown.at,
              mine: known.every(isMine),
            };
    }
    const failed = turnFailed.has(m.rel);
    const added = turnAdded.get(m.rel);
    const inHunk =
      added !== undefined && m.rawLines.some((l) => added.has(l.trim()));
    // No snapshots: the agent paths are the only signal; unknown ones fail closed. With
    // snapshots they are ignored: the assets list also holds read files and the user's own edits.
    const agentFile = c.r.agentPathsUnknown === true || c.agentSet.has(m.abs);
    const unsnapped = unsnappedWrites.has(m.abs);
    const byAgent = hasSnapshots ? failed || inHunk || unsnapped : agentFile;
    const inSessionChange = hasSnapshots
      ? failed || turnFiles.has(m.rel) || unsnapped
      : agentFile;
    done.push(build(c, root, m, origin, byAgent, inSessionChange));
  }
  return done;
}

/** Files outside any repo (a non-git folder): only the session's own files are read. */
async function scanLoose(c: Ctx, files: string[]): Promise<void> {
  for (const abs of files) {
    if (expired(c)) return;
    const f = await readComments(abs, relative(c.realCwd, abs));
    if (f === null) continue;
    for (const m of f.comments) {
      if (c.out.length >= MAX_MATCHES) {
        c.state.truncated = true;
        return;
      }
      c.out.push(build(c, c.realCwd, m, { kind: 'uncommitted' }, true, true));
    }
  }
}

export async function scanAiComments(
  r: AiScanRequest,
  inserted: AiInsertedRecord,
  o: { now?: () => number; timeoutMs?: number } = {},
): Promise<AiScan> {
  const now = o.now ?? Date.now;
  // Git reports real paths; the session may hold symlinked ones. Compare on both forms.
  const real = (p: string): Promise<string> => realpath(p).catch(() => p);
  const realCwd = await real(r.cwd);
  const realAgent = await Promise.all(r.agentPaths.map(real));
  const c: Ctx = {
    agentSet: new Set([...r.agentPaths, ...realAgent]),
    realCwd,
    r,
    inserted,
    now,
    deadline: now() + (o.timeoutMs ?? SCAN_TIMEOUT_MS),
    out: [],
    errors: [],
    state: { truncated: false, timedOut: false },
  };
  const finish = (): AiScan => ({
    comments: c.out,
    truncated: c.state.truncated,
    timedOut: c.state.timedOut,
    scannedAt: now(),
    errors: c.errors,
  });
  try {
    const found = await discoverSessionRepos(r.cwd, r.agentPaths);
    if (expired(c)) return finish();
    if (found.kind === 'single') {
      await scanRepo(c, found.root);
    } else {
      const roots = found.repos.map((x) => x.root);
      for (const root of roots) {
        if (expired(c)) break;
        await scanRepo(c, root);
      }
      const loose = [...new Set(realAgent)].filter(
        (p) =>
          isAbsolute(p) &&
          !roots.some((root) => p === root || p.startsWith(root + sep)),
      );
      await scanLoose(c, loose);
    }
  } catch (e) {
    c.errors.push(e instanceof Error ? e.message : String(e));
  }
  return finish();
}
