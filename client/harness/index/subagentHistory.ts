// Sub-agent history for the harness-index task. Claude Code keeps each sub-agent's
// transcript at <project>/<sessionId>/subagents/agent-<agentId>.jsonl next to a small
// agent-<agentId>.meta.json that names the parent's Agent tool_use id. Transcripts can
// be tens of MB: they are read as a byte stream from where the last read stopped
// (cached per file), only user/assistant records are parsed, and the reply is capped.
import { open, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { ChatItem } from '../../../shared/harness/types';
import { initialAdapterState, reduceTranscriptRecord, type AdapterState } from '../claude/adapter';

export const MAX_ITEMS = 300;
const INPUT_CAP = 400;
const TEXT_CAP = 20_000;
const CACHE_FILES = 8;
const CHUNK = 1 << 20;
const AGENT_ID = /^[A-Za-z0-9_-]{1,80}$/;
// Big records the CLI keeps for itself; never user/assistant, so never parsed.
const SKIP_PREFIXES = ['{"type":"api-request', '{"type":"data-flow', '{"type":"queue-operation'];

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

async function readMeta(dir: string, agentId: string): Promise<SubagentMeta | null> {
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
export async function findSubagent(dir: string, toolUseId: string, agentId?: string): Promise<SubagentMeta | null> {
  if (agentId !== undefined) {
    if (!AGENT_ID.test(agentId)) return null;
    const m = await readMeta(dir, agentId);
    if (m !== null && m.toolUseId === toolUseId) return m;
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
    const m = await readMeta(dir, id);
    if (m !== null && m.toolUseId === toolUseId) return m;
  }
  return null;
}

// ---- incremental transcript reading ----

interface Cached {
  offset: number;
  state: AdapterState;
}
const cache = new Map<string, Cached>();
let linesParsed = 0;

export function clearSubagentCache(): void {
  cache.clear();
  linesParsed = 0;
}

/** For tests: how many lines were JSON-parsed since the last clear. */
export function subagentCacheStats(): { files: number; linesParsed: number } {
  return { files: cache.size, linesParsed };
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

function foldLine(s: AdapterState, line: Buffer): AdapterState {
  const head = line.subarray(0, 40).toString('utf8');
  if (!head.startsWith('{') || SKIP_PREFIXES.some((p) => head.startsWith(p))) return s;
  let rec: unknown;
  try {
    rec = JSON.parse(line.toString('utf8'));
  } catch {
    return s;
  }
  linesParsed++;
  return reduceTranscriptRecord(s, rec);
}

function cap(text: string, n: number): string {
  return text.length > n ? `${text.slice(0, n)}…` : text;
}

function trimInput(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(input)) {
    if (typeof val === 'string') out[k] = cap(val, INPUT_CAP);
    else if (val !== null && typeof val === 'object') {
      const j = JSON.stringify(val);
      out[k] = j.length > INPUT_CAP ? cap(j, INPUT_CAP) : val;
    } else out[k] = val;
  }
  return out;
}

function trimItem(it: ChatItem): ChatItem {
  switch (it.kind) {
    case 'tool':
      return { ...it, input: trimInput(it.input) };
    case 'assistant':
    case 'user':
      return { ...it, text: cap(it.text, TEXT_CAP) };
    default:
      return it;
  }
}

/**
 * Chat items of one sub-agent transcript: the last MAX_ITEMS, long fields cut.
 * Reads only bytes appended since the previous call for the same file.
 */
export async function readSubagentItems(path: string): Promise<{ items: ChatItem[]; omitted: number; bytes: number }> {
  let fh;
  try {
    fh = await open(path, 'r');
  } catch {
    return { items: [], omitted: 0, bytes: 0 };
  }
  try {
    const size = (await fh.stat()).size;
    let c = cache.get(path);
    if (c === undefined || size < c.offset) c = { offset: 0, state: initialAdapterState() };
    let state = c.state;
    let offset = c.offset;
    let pending: Buffer = Buffer.alloc(0);
    let pos = offset;
    while (pos < size) {
      const buf = Buffer.alloc(Math.min(CHUNK, size - pos));
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      if (bytesRead === 0) break;
      pos += bytesRead;
      let data = pending.length ? Buffer.concat([pending, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
      let nl = data.indexOf(10);
      while (nl >= 0) {
        state = foldLine(state, data.subarray(0, nl));
        offset += nl + 1;
        data = data.subarray(nl + 1);
        nl = data.indexOf(10);
      }
      // A trailing partial line waits for its newline (the next read starts at it).
      pending = Buffer.from(data);
    }
    remember(path, { offset, state });
    const all = [...state.items.values()];
    const omitted = Math.max(0, all.length - MAX_ITEMS);
    return { items: all.slice(omitted).map(trimItem), omitted, bytes: size };
  } finally {
    await fh.close();
  }
}
