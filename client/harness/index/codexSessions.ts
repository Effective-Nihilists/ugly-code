// Codex sessions for Home, read straight from Codex's rollout files (spec rulings 7
// and 8): no app-server in the index task. IO is injected like sessionIndex.ts.
//
// Layout (codex-cli 0.179): <codexHome>/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl.
// The first line is session_meta (id, cwd, source, git; ~30 KB). A sub-agent thread
// has its own rollout whose source names its parent: those are left out of the list
// and counted into their top-level thread's disk. Names the user (or Codex) gave a
// thread live in <codexHome>/session_index.jsonl, later lines winning.
import { join } from 'node:path';
import { z } from 'zod';
import type { SessionRow } from '../../../shared/harness/types';
import { rowTitle, titleFromText } from '../../../shared/harness/title';
import { recordedDuration, type ReadRangeFn } from './sessionIndex';
import type { ReaddirFn } from './sessionDisk';

export interface CodexStat {
  size: number;
  mtimeMs: number;
  isDirectory: boolean;
}

export interface CodexDeps {
  /** CODEX_HOME, else ~/.codex (see codexHomeDir). */
  codexHome: string;
  /** lstat semantics; null = missing. */
  stat: (path: string) => Promise<CodexStat | null>;
  readdir: ReaddirFn;
  readRange: ReadRangeFn;
  rm: (path: string) => Promise<void>;
  /** Delete refs/ugly-code/<id>/* in the session's repo. */
  pruneRefs: (cwd: string, sessionId: string) => Promise<void>;
}

/** One listed Codex thread, with every rollout file that belongs to it. */
export interface CodexSession {
  guardianIds?: string[];
  sessionId: string;
  cwd: string;
  branch?: string;
  title: string;
  turnDurationMs?: number;
  lastActive: number;
  createdAt?: number;
  diskBytes: number;
  /** Its own rollout first, then its sub-agents' rollouts. */
  paths: string[];
}

const META_MAX = 256 * 1024;
const PROMPT_MAX = 1024 * 1024;
const INDEX_MAX = 16 * 1024 * 1024;
const ID_RE = /^[0-9a-f-]{8,64}$/i;
const ROLLOUT_RE = /^rollout-.*\.jsonl$/;

export function codexHomeDir(
  env: Record<string, string | undefined>,
  home: string,
): string {
  const custom = env.CODEX_HOME?.trim();
  return custom !== undefined && custom !== '' ? custom : join(home, '.codex');
}

const MetaLineSchema = z.object({
  type: z.literal('session_meta'),
  timestamp: z.unknown().optional(),
  payload: z.object({
    id: z.string().regex(ID_RE),
    cwd: z.string(),
    source: z.unknown().optional(),
    thread_source: z.string().nullish(),
    parent_thread_id: z.string().nullish(),
    git: z.object({ branch: z.string().nullish() }).nullish(),
  }),
});
const GuardianSourceSchema = z.object({
  subagent: z.object({ other: z.literal('guardian') }),
});
const SubagentSourceSchema = z.object({
  subagent: z.object({
    thread_spawn: z.object({ parent_thread_id: z.string() }),
  }),
});
const UserEventSchema = z.object({
  type: z.literal('event_msg'),
  payload: z.object({ type: z.literal('user_message'), message: z.string() }),
});
const UserItemSchema = z.object({
  type: z.literal('response_item'),
  payload: z.object({
    type: z.literal('message'),
    role: z.literal('user'),
    content: z.array(
      z.object({ type: z.string(), text: z.string().optional() }),
    ),
  }),
});
const IndexLineSchema = z.object({ id: z.string(), thread_name: z.string() });

interface Parsed {
  createdAt?: number;
  id: string;
  cwd: string;
  branch?: string;
  /** Set for a sub-agent rollout; '' when its parent is not named. */
  parentId?: string;
  guardian?: boolean;
  turnDurationMs?: number;
  firstPrompt?: string;
}

function parseJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

function parseMeta(line: string): Parsed | null {
  const r = MetaLineSchema.safeParse(parseJson(line));
  if (!r.success) return null;
  const p = r.data.payload;
  const createdAt =
    typeof r.data.timestamp === 'string' ? Date.parse(r.data.timestamp) : NaN;
  const sub = SubagentSourceSchema.safeParse(p.source);
  // Guardian reviews have a dedicated writer. Codex records the parent
  // alongside source rather than in source.subagent.thread_spawn.
  const guardian =
    p.thread_source === 'guardian_review' ||
    GuardianSourceSchema.safeParse(p.source).success;
  const parentId = sub.success
    ? sub.data.subagent.thread_spawn.parent_thread_id
    : guardian || p.thread_source === 'subagent'
      ? (p.parent_thread_id ?? '')
      : undefined;
  const branch = p.git?.branch ?? undefined;
  return {
    id: p.id,
    ...(Number.isFinite(createdAt) ? { createdAt } : {}),
    cwd: p.cwd,
    ...(branch !== undefined ? { branch } : {}),
    ...(guardian ? { guardian: true } : {}),
    ...(parentId !== undefined ? { parentId } : {}),
  };
}

// Context Codex injects as user messages: the AGENTS.md text and tagged blocks.
// A whole `<tag>...</tag>` block is already stripped by titleFromText.
function injected(text: string): boolean {
  const t = text.trimStart();
  return (
    t.startsWith('/goal ') ||
    t.startsWith('# AGENTS.md') ||
    t.startsWith('<environment_context>') ||
    t.startsWith('<user_instructions>') ||
    t.startsWith('<INSTRUCTIONS>')
  );
}

/** First thing the user typed, from the rollout's head; undefined when none yet. */
function firstPromptOf(text: string, whole: boolean): string | undefined {
  const lines = text.split('\n');
  if (!whole) lines.pop(); // possibly cut
  for (const line of lines) {
    if (!line.includes('"user')) continue; // cheap filter: role user / user_message
    const json = parseJson(line);
    const ev = UserEventSchema.safeParse(json);
    let msg: string | undefined;
    if (ev.success) msg = ev.data.payload.message;
    else {
      const it = UserItemSchema.safeParse(json);
      if (it.success)
        msg = it.data.payload.content
          .flatMap((c) =>
            c.type === 'input_text' && c.text !== undefined ? [c.text] : [],
          )
          .join('\n');
    }
    if (msg === undefined || injected(msg)) continue;
    if (titleFromText(msg) !== null) return msg;
  }
  return undefined;
}

// Per rollout, keyed on size + mtime. The meta line never changes once written,
// and neither does the first prompt once found, so a growing rollout keeps those
// and only refreshes the tail for timing. The index task is one long-lived local process.
const cache = new Map<
  string,
  { size: number; mtime: number; parsed: Parsed | null }
>();
let indexCache: {
  size: number;
  mtime: number;
  names: Map<string, string>;
} | null = null;

export function clearCodexCache(): void {
  cache.clear();
  indexCache = null;
}

async function parseRollout(
  d: CodexDeps,
  path: string,
  size: number,
  prev: Parsed | null | undefined,
): Promise<Parsed | null> {
  if (prev?.parentId !== undefined) return prev;
  const tail = async () => {
    const bytes = Math.min(size, 64 * 1024);
    return recordedDuration(
      await d.readRange(path, size - bytes, bytes),
      'codex',
    );
  };
  if (prev?.firstPrompt !== undefined) {
    const { turnDurationMs: _old, ...rest } = prev;
    return { ...rest, ...(await tail()) };
  }
  let meta = prev ?? null;
  let head: string | null = null;
  if (meta === null) {
    head = await d.readRange(path, 0, Math.min(size, META_MAX));
    const nl = head.indexOf('\n');
    if (nl < 0 && size > META_MAX) return null; // meta line too long to trust
    meta = parseMeta(nl < 0 ? head : head.slice(0, nl));
    if (meta === null || meta.parentId !== undefined) return meta;
  }
  const len = Math.min(size, PROMPT_MAX);
  // A rollout under META_MAX was read whole already.
  const text =
    head !== null && size <= META_MAX ? head : await d.readRange(path, 0, len);
  const firstPrompt = firstPromptOf(text, len === size);
  const timing =
    len === size ? recordedDuration(text.slice(-65536), 'codex') : await tail();
  return {
    ...meta,
    ...timing,
    ...(firstPrompt !== undefined ? { firstPrompt } : {}),
  };
}

async function listDir(d: CodexDeps, path: string): Promise<string[]> {
  try {
    return await d.readdir(path);
  } catch {
    return [];
  }
}

/** Every rollout-*.jsonl at sessions/YYYY/MM/DD/. */
async function rolloutPaths(d: CodexDeps): Promise<string[]> {
  let level = [join(d.codexHome, 'sessions')];
  for (let depth = 0; depth < 3; depth++) {
    const next = await Promise.all(
      level.map(async (dir) =>
        (await listDir(d, dir))
          .filter((n) => /^\d+$/.test(n))
          .map((n) => join(dir, n)),
      ),
    );
    level = next.flat();
  }
  const files = await Promise.all(
    level.map(async (dir) =>
      (await listDir(d, dir))
        .filter((n) => ROLLOUT_RE.test(n))
        .map((n) => join(dir, n)),
    ),
  );
  return files.flat();
}

/** Latest thread_name per id from session_index.jsonl; empty when missing. */
async function threadNames(d: CodexDeps): Promise<Map<string, string>> {
  const path = join(d.codexHome, 'session_index.jsonl');
  const st = await d.stat(path).catch(() => null);
  if (!st || st.isDirectory) {
    indexCache = null;
    return new Map();
  }
  if (indexCache?.size === st.size && indexCache.mtime === st.mtimeMs)
    return indexCache.names;
  const names = new Map<string, string>();
  const text = await d.readRange(path, 0, Math.min(st.size, INDEX_MAX));
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const r = IndexLineSchema.safeParse(parseJson(line));
    if (r.success && r.data.thread_name.trim() !== '')
      names.set(r.data.id, r.data.thread_name);
  }
  indexCache = { size: st.size, mtime: st.mtimeMs, names };
  return names;
}

/** Every top-level Codex thread on disk, newest activity first. */
export async function scanCodexSessions(d: CodexDeps): Promise<CodexSession[]> {
  const [paths, names] = await Promise.all([rolloutPaths(d), threadNames(d)]);
  const files = await Promise.all(
    paths.map(async (path) => {
      const st = await d.stat(path).catch(() => null);
      if (!st || st.isDirectory) return null;
      const hit = cache.get(path);
      if (hit?.size === st.size && hit.mtime === st.mtimeMs)
        return { path, st, parsed: hit.parsed };
      let parsed: Parsed | null;
      try {
        parsed = await parseRollout(d, path, st.size, hit?.parsed);
      } catch {
        parsed = null;
      }
      cache.set(path, { size: st.size, mtime: st.mtimeMs, parsed });
      return { path, st, parsed };
    }),
  );
  const seen = new Set(paths);
  for (const k of cache.keys()) if (!seen.has(k)) cache.delete(k);

  const byId = new Map<string, { path: string; st: CodexStat; p: Parsed }>();
  for (const f of files)
    if (f?.parsed)
      byId.set(f.parsed.id, { path: f.path, st: f.st, p: f.parsed });

  // A sub-agent's top-level thread, following parents (sub-agents of sub-agents).
  const rootOf = (id: string): string | null => {
    let cur = byId.get(id);
    for (let hops = 0; cur && hops < 32; hops++) {
      if (cur.p.parentId === undefined) return cur.p.id;
      if (cur.p.parentId === '') return null;
      cur = byId.get(cur.p.parentId);
    }
    return null;
  };

  const out = new Map<string, CodexSession>();
  for (const f of byId.values()) {
    if (f.p.parentId !== undefined) continue;
    out.set(f.p.id, {
      sessionId: f.p.id,
      cwd: f.p.cwd,
      ...(f.p.branch !== undefined ? { branch: f.p.branch } : {}),
      title: rowTitle({
        ...(names.has(f.p.id) ? { customTitle: names.get(f.p.id) } : {}),
        summary: '',
        ...(f.p.firstPrompt !== undefined
          ? { firstPrompt: f.p.firstPrompt }
          : {}),
      }),
      ...(f.p.createdAt !== undefined ? { createdAt: f.p.createdAt } : {}),
      lastActive: f.st.mtimeMs,
      ...(f.p.turnDurationMs !== undefined
        ? { turnDurationMs: f.p.turnDurationMs }
        : {}),
      diskBytes: f.st.size,
      paths: [f.path],
    });
  }
  for (const f of byId.values()) {
    if (f.p.parentId === undefined) continue;
    const root = rootOf(f.p.id);
    const s = root === null ? undefined : out.get(root);
    if (!s) continue; // orphan: its thread is gone
    s.diskBytes += f.st.size;
    s.paths.push(f.path);
    if (f.p.guardian) (s.guardianIds ??= []).push(f.p.id);
  }
  return [...out.values()].sort((a, b) => b.lastActive - a.lastActive);
}

/** Home rows; a thread our own proxy runs reads as idle (homeModel refines it). */
export async function codexSessionRows(
  d: CodexDeps,
  live: string[],
): Promise<SessionRow[]> {
  const liveIds = new Set(live);
  return (await scanCodexSessions(d)).map(({ paths: _paths, ...s }) => ({
    ...s,
    harness: 'codex' as const,
    status: liveIds.has(s.sessionId)
      ? ('idle' as const)
      : ('not_running' as const),
  }));
}

/**
 * Delete a Codex thread: its rollout, its sub-agents' rollouts and our refs.
 * session_index.jsonl keeps its stale line (Codex ignores ids with no rollout).
 * Refuses (ok:false) a bad id, one our proxy runs, or one not on disk. Only
 * paths found by the scan are removed.
 */
export async function deleteCodexSession(
  d: CodexDeps,
  sessionId: string,
  live: string[],
  /** The repo whose refs/ugly-code/<id> to prune; default the thread's folder. */
  refsCwd?: string,
): Promise<{ ok: boolean }> {
  if (!ID_RE.test(sessionId) || live.includes(sessionId)) return { ok: false };
  const s = (await scanCodexSessions(d)).find((x) => x.sessionId === sessionId);
  if (!s) return { ok: false };
  for (const p of s.paths) {
    await d.rm(p);
    cache.delete(p);
  }
  try {
    await d.pruneRefs(refsCwd ?? s.cwd, sessionId);
  } catch (e) {
    console.warn('harness-index: pruning snapshot refs failed', e);
  }
  return { ok: true };
}
