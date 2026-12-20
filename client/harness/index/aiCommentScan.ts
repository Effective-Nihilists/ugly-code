// The scan behind the @ai tray: every open @ai comment in the session's repos, and who
// wrote it. Runs in the harness-index task (node). Read-only.
//
// Origins (planner's call 4): in a repo with turn snapshots, turn diffs decide
// `byAgent` / `inSessionChange`; the session's `agentPaths` (files written by tool calls)
// decide only in repos with no snapshots and for files outside any repo.
//
// Turn diffs: for each turn n, `git diff -U0 turn-n <end>` where <end> is `turn-n-end`
// when that ref exists, else the working tree (a running turn). The added lines of each
// file are collected as trimmed text. A comment counts as in a turn hunk when its first
// raw line (trimmed) equals an added line of the same file in ANY turn diff of the
// session. That maps an old hunk onto the comment's current line without line math.
// A file new in the working tree (untracked, so absent from `git diff <ref>`) and
// missing from the turn-n tree counts as wholly added.
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { findAiComments } from '../../../shared/harness/aiComments';
import type {
  AiComment,
  AiOrigin,
  AiScan,
  AiScanRequest,
} from '../../../shared/harness/aiCommentSchemas';
import { git } from '../../studio/agent/finish/gitExec';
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

interface Ctx {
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
}

async function readComments(
  abs: string,
  rel: string,
): Promise<{ comments: RawComment[]; lines: string[] } | null> {
  try {
    if ((await stat(abs)).size > MAX_FILE_BYTES) return null;
    const text = await readFile(abs, 'utf8');
    const comments = findAiComments(text).map((m) => ({
      rel,
      abs,
      line: m.line,
      endLine: m.endLine,
      opener: m.opener,
      body: m.body,
      rawLines: m.rawLines,
    }));
    return { comments, lines: text.split(/\r?\n/) };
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
      const p = l.slice(4).replace(/\t.*$/, '');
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
    if (expired(c)) return;
    if (c.out.length + found.length >= MAX_MATCHES) {
      c.state.truncated = true;
      break;
    }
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
  }
  if (found.length === 0) return;
  const files = [...new Set(found.map((m) => m.rel))];
  if (expired(c)) return;

  const email = (await git(root, ['config', 'user.email'])).stdout
    .trim()
    .toLowerCase();
  const hasHead =
    (await git(root, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])).code ===
    0;

  // Uncommitted: added ranges against HEAD, plus untracked files, or everything on an unborn HEAD.
  const ranges = new Map<string, [number, number][]>();
  const tracked = new Set<string>();
  if (hasHead) {
    for (const b of chunks(files, BATCH)) {
      if (expired(c)) return;
      const d = await git(root, [
        'diff',
        '-U0',
        '--no-renames',
        'HEAD',
        '--',
        ...b.map(lit),
      ]);
      for (const [f, v] of parseDiff(d.stdout)) ranges.set(f, v.ranges);
      const t = await git(root, ['ls-files', '-z', '--', ...b.map(lit)]);
      for (const f of t.stdout.split('\0')) if (f !== '') tracked.add(f);
    }
  }

  // Turn diffs.
  const turns = await listTurnSnapshots(root, c.r.sessionId);
  const hasSnapshots = turns.length > 0;
  const turnAdded = new Map<string, Set<string>>();
  const turnFiles = new Set<string>();
  for (const n of turns) {
    if (expired(c)) return;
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
      if (expired(c)) return;
      const d = await git(root, [
        'diff',
        '-U0',
        '--no-renames',
        start,
        ...end,
        '--',
        ...b.map(lit),
      ]);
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

  // One blame per file, with every committed comment line as its own -L range.
  const blamed = new Map<
    string,
    { author: string; mail: string; at: number }
  >();
  const need = new Map<string, number[]>();
  for (const m of found) {
    const uncommitted =
      !hasHead ||
      !tracked.has(m.rel) ||
      (ranges.get(m.rel) ?? []).some(([a, z]) => m.line >= a && m.line <= z);
    if (uncommitted) continue;
    need.set(m.rel, [...(need.get(m.rel) ?? []), m.line]);
  }
  for (const [rel, lines] of need) {
    if (expired(c)) return;
    const args = ['blame', '--porcelain'];
    for (const n of lines) args.push('-L', `${n},${n}`);
    const b = await git(root, [...args, '--', rel]);
    if (b.code !== 0) {
      c.errors.push(`${join(root, rel)}: git blame failed`);
      continue;
    }
    const info = new Map<
      string,
      { author?: string; mail?: string; at?: number }
    >();
    let sha = '';
    let finalNo = 0;
    for (const l of b.stdout.split('\n')) {
      const h = /^([0-9a-f]{40}) \d+ (\d+)/.exec(l);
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
        blamed.set(`${rel}\0${finalNo}`, {
          author: cur.author,
          mail: cur.mail ?? '',
          at: cur.at,
        });
    }
  }

  const done: AiComment[] = [];
  for (const m of found) {
    if (expired(c)) return;
    const abs = m.abs;
    const bl = blamed.get(`${m.rel}\0${m.line}`);
    const origin: AiOrigin =
      bl === undefined
        ? { kind: 'uncommitted' }
        : {
            kind: 'committed',
            author: bl.author,
            at: bl.at,
            mine: email !== '' && bl.mail === email,
          };
    const first = (m.rawLines[0] ?? '').trim();
    const byAgent = hasSnapshots
      ? turnAdded.get(m.rel)?.has(first) === true
      : c.r.agentPaths.includes(abs);
    const inSessionChange = hasSnapshots
      ? turnFiles.has(m.rel)
      : c.r.agentPaths.includes(abs);
    done.push({
      absPath: abs,
      repo: root,
      relPath: m.rel,
      line: m.line,
      endLine: m.endLine,
      opener: m.opener,
      body: m.body,
      rawLines: m.rawLines,
      origin,
      byAgent,
      insertedHere: c.inserted.has(abs, m.body),
      inSessionChange,
    });
  }
  c.out.push(...done);
}

/** Files outside any repo (a non-git folder): only the session's own files are read. */
async function scanLoose(c: Ctx, cwd: string, files: string[]): Promise<void> {
  for (const abs of files) {
    if (expired(c)) return;
    if (c.out.length >= MAX_MATCHES) {
      c.state.truncated = true;
      return;
    }
    const f = await readComments(abs, relative(cwd, abs));
    if (f === null) continue;
    for (const m of f.comments) {
      if (c.out.length >= MAX_MATCHES) {
        c.state.truncated = true;
        return;
      }
      c.out.push({
        absPath: abs,
        repo: cwd,
        relPath: m.rel,
        line: m.line,
        endLine: m.endLine,
        opener: m.opener,
        body: m.body,
        rawLines: m.rawLines,
        origin: { kind: 'uncommitted' },
        byAgent: true,
        insertedHere: c.inserted.has(abs, m.body),
        inSessionChange: true,
      });
    }
  }
}

export async function scanAiComments(
  r: AiScanRequest,
  inserted: AiInsertedRecord,
  o: { now?: () => number; timeoutMs?: number } = {},
): Promise<AiScan> {
  const now = o.now ?? Date.now;
  const c: Ctx = {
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
      const loose = r.agentPaths.filter(
        (p) =>
          isAbsolute(p) &&
          !roots.some((root) => p === root || p.startsWith(root + sep)),
      );
      await scanLoose(c, r.cwd, loose);
    }
  } catch (e) {
    c.errors.push(e instanceof Error ? e.message : String(e));
  }
  return finish();
}
