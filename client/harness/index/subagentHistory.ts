// Sub-agent history for the harness-index task. Claude Code keeps each sub-agent's
// transcript at <project>/<sessionId>/subagents/agent-<agentId>.jsonl next to a small
// agent-<agentId>.meta.json that names the parent's Agent tool_use id. Transcripts can
// be tens of MB: they are read as a byte stream from where the last read stopped
// (cached per file), only user/assistant records are parsed, and the reply is capped.
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { ChatItem } from '../../../shared/harness/types';
import {
  initialAdapterState,
  reduceTranscriptRecord,
  SUB_ITEMS_MAX,
  type AdapterState,
} from '../claude/adapter';
import { trimItem } from '../claude/trimItems';
import { projectSlug } from './sessionDisk';

export const MAX_ITEMS = SUB_ITEMS_MAX;
const CACHE_FILES = 8;
const CHUNK = 1 << 20;
const AGENT_ID = /^[A-Za-z0-9_-]{1,80}$/;
// Big records the CLI keeps for itself; never user/assistant, so never parsed.
const SKIP_PREFIXES = [
  '{"type":"api-request',
  '{"type":"data-flow',
  '{"type":"queue-operation',
];

export interface SubagentMeta {
  agentId: string;
  toolUseId: string;
  description: string;
  agentType?: string;
  model?: string;
  background: boolean;
  finished: boolean;
  parentAgentId?: string;
  /** Absolute path of its transcript. */
  path: string;
}

const MetaFileSchema = z.object({
  description: z.string().catch(''),
  toolUseId: z.string().optional().catch(undefined),
  agentType: z.string().optional().catch(undefined),
  model: z.string().optional().catch(undefined),
  requestShape: z.string().optional().catch(undefined),
  finished: z.boolean().optional().catch(undefined),
  parentAgentId: z.string().optional().catch(undefined),
});

// toolUseId -> agentId per subagents folder (meta files never change their tool use id).
const metaMemo = new Map<string, Map<string, string>>();
let metaReads = 0;

async function readMeta(
  dir: string,
  agentId: string,
): Promise<SubagentMeta | null> {
  metaReads++;
  let raw: string;
  try {
    raw = await readFile(join(dir, `agent-${agentId}.meta.json`), 'utf8');
  } catch {
    return null;
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    console.warn('subagentHistory: unreadable meta file', agentId);
    return null;
  }
  const p = MetaFileSchema.safeParse(json);
  if (!p.success || p.data.toolUseId === undefined) return null;
  const m = p.data;
  return {
    agentId,
    toolUseId: p.data.toolUseId,
    description: m.description,
    ...(m.agentType ? { agentType: m.agentType } : {}),
    ...(m.model ? { model: m.model } : {}),
    background: m.requestShape === 'background',
    finished: m.finished === true,
    ...(m.parentAgentId ? { parentAgentId: m.parentAgentId } : {}),
    path: join(dir, `agent-${agentId}.jsonl`),
  };
}

/** The sub-agent started by tool use `toolUseId`, from the meta files in `dir` (transcripts are not read). */
export async function findSubagent(
  dir: string,
  toolUseId: string,
  agentId?: string,
): Promise<SubagentMeta | null> {
  if (agentId !== undefined && !AGENT_ID.test(agentId)) return null;
  const memo = metaMemo.get(dir) ?? new Map<string, string>();
  metaMemo.set(dir, memo);
  for (const id of new Set([agentId, memo.get(toolUseId)])) {
    if (id === undefined) continue;
    const m = await readMeta(dir, id);
    // background_tasks_changed can arrive without the original Agent block.
    // Its synthetic card names the task, while disk metadata keeps the tool id.
    if (m && id === agentId && toolUseId === 'background-' + id && m.background)
      return m;
    if (m !== null && m.toolUseId === toolUseId) {
      memo.set(toolUseId, id);
      return m;
    }
  }
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return null;
  }
  for (const n of names) {
    const id = /^agent-(.+)\.meta\.json$/.exec(n)?.[1];
    if (id === undefined || !AGENT_ID.test(id)) continue;
    if ([...memo.values()].includes(id)) continue; // already known to belong to another tool use
    const m = await readMeta(dir, id);
    if (m === null) continue;
    memo.set(m.toolUseId, id);
    if (m.toolUseId === toolUseId) return m;
  }
  return null;
}

// ---- where a session's sub-agents live ----

const dirMemo = new Map<string, string>();

async function isDir(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

/** The /tmp and /private/tmp spellings of one path (macOS), plus its real path. */
async function cwdVariants(cwd: string): Promise<string[]> {
  const out = [cwd];
  try {
    out.push(await realpath(cwd));
  } catch {
    // a deleted project folder: the recorded spelling is all there is
  }
  for (const c of [...out]) {
    if (c.startsWith('/private/')) out.push(c.slice('/private'.length));
    else if (/^\/(tmp|var|etc)\//.test(c)) out.push(`/private${c}`);
  }
  return [...new Set(out)];
}

/**
 * `<config>/projects/<slug>/<sessionId>/subagents`, or null. Tries the slug of cwd and
 * of its other spellings, then any project folder holding the session (a CLI that
 * slugged the path differently). Found folders are remembered.
 */
export async function findSubagentDir(
  configRoot: string,
  cwd: string,
  sessionId: string,
): Promise<string | null> {
  const key = `${configRoot}\0${sessionId}`;
  const known = dirMemo.get(key);
  if (known !== undefined && (await isDir(known))) return known;
  const projects = join(configRoot, 'projects');
  for (const c of await cwdVariants(cwd)) {
    const d = join(projects, projectSlug(c), sessionId, 'subagents');
    if (await isDir(d)) {
      dirMemo.set(key, d);
      return d;
    }
  }
  let names: string[];
  try {
    names = await readdir(projects);
  } catch {
    return null;
  }
  // Folders that start like our slug first (a long path cut at 200 chars), then the rest.
  const prefix = projectSlug(cwd).slice(0, 200);
  names.sort(
    (a, b) => Number(b.startsWith(prefix)) - Number(a.startsWith(prefix)),
  );
  for (const n of names) {
    const d = join(projects, n, sessionId, 'subagents');
    if (await isDir(d)) {
      dirMemo.set(key, d);
      return d;
    }
  }
  return null;
}

// ---- incremental transcript reading ----

interface Cached {
  offset: number;
  state: AdapterState;
}

/** How one transcript format is read: which lines to parse and how each folds in. */
export interface TranscriptFormat {
  /** From a line's first HEAD_BYTES bytes: parse it at all? */
  wanted: (head: string) => boolean;
  fold: (s: AdapterState, rec: unknown) => AdapterState;
}

const HEAD_BYTES = 160;

/** Claude Code sub-agent transcripts (the default). */
export const CLAUDE_TRANSCRIPT: TranscriptFormat = {
  wanted: (head) =>
    head.startsWith('{') && !SKIP_PREFIXES.some((p) => head.startsWith(p)),
  fold: reduceTranscriptRecord,
};
const cache = new Map<string, Cached>();
let linesParsed = 0;

export function clearSubagentCache(): void {
  cache.clear();
  metaMemo.clear();
  dirMemo.clear();
  linesParsed = 0;
  metaReads = 0;
}

/** For tests: lines JSON-parsed and meta files read since the last clear. */
export function subagentCacheStats(): {
  files: number;
  linesParsed: number;
  metaReads: number;
} {
  return { files: cache.size, linesParsed, metaReads };
}

function remember(path: string, c: Cached): void {
  cache.delete(path);
  cache.set(path, c);
  while (cache.size > CACHE_FILES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function foldLine(
  f: TranscriptFormat,
  s: AdapterState,
  line: Buffer,
): AdapterState {
  if (!f.wanted(line.subarray(0, HEAD_BYTES).toString('utf8'))) return s;
  let rec: unknown;
  try {
    rec = JSON.parse(line.toString('utf8'));
  } catch {
    return s;
  }
  linesParsed++;
  return f.fold(s, rec);
}

/** Keep the cached state small: items trimmed, at most MAX_ITEMS, the rest counted as dropped. */
function compact(st: AdapterState): AdapterState {
  const items = new Map<string, ChatItem>();
  for (const [k, it] of st.items) items.set(k, trimItem(it));
  let dropped = st.dropped ?? 0;
  for (const k of items.keys()) {
    if (items.size <= MAX_ITEMS) break;
    items.delete(k);
    dropped++;
  }
  return { ...st, items, dropped };
}

/**
 * Chat items of one sub-agent transcript: the last MAX_ITEMS, long fields cut.
 * Reads only bytes appended since the previous call for the same file. `format`
 * defaults to Claude Code's; a Codex rollout passes CODEX_ROLLOUT.
 */
export async function readSubagentItems(
  path: string,
  format: TranscriptFormat = CLAUDE_TRANSCRIPT,
): Promise<{
  items: ChatItem[];
  omitted: number;
  bytes: number;
  /** The folded state, for format-specific fields (Codex: still running). */
  state: AdapterState;
}> {
  let fh;
  try {
    fh = await open(path, 'r');
  } catch {
    return { items: [], omitted: 0, bytes: 0, state: initialAdapterState() };
  }
  try {
    const size = (await fh.stat()).size;
    let c = cache.get(path);
    if (c === undefined || size < c.offset)
      c = { offset: 0, state: initialAdapterState() };
    let state = c.state;
    let offset = c.offset;
    // Pieces of a line that spans chunks; joined once, when its newline arrives.
    let pending: Buffer[] = [];
    let pos = offset;
    while (pos < size) {
      const buf = Buffer.alloc(Math.min(CHUNK, size - pos));
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      if (bytesRead === 0) break;
      pos += bytesRead;
      let data = buf.subarray(0, bytesRead);
      let nl = data.indexOf(10);
      while (nl >= 0) {
        const head = data.subarray(0, nl);
        const line = pending.length ? Buffer.concat([...pending, head]) : head;
        pending = [];
        state = foldLine(format, state, line);
        offset += line.length + 1;
        data = data.subarray(nl + 1);
        nl = data.indexOf(10);
      }
      // A trailing partial line waits for its newline (the next read starts at it).
      if (data.length) pending.push(Buffer.from(data));
      state = compact(state);
    }
    state = compact(state);
    remember(path, { offset, state });
    return {
      items: [...state.items.values()],
      omitted: state.dropped ?? 0,
      bytes: size,
      state,
    };
  } finally {
    await fh.close();
  }
}
