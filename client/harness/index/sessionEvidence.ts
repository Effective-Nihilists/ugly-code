// What a session did to files, read from its whole transcript on disk. The chat only
// holds what the SDK returns (the part after the last compaction), and a session also
// writes through sub-agents and shell commands, so the chat alone misses most of it.
// Reads are incremental: a transcript is appended to, so each call parses only new lines.
import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { ASSET_TOOL_PREFIX } from '../../../shared/harness/assets';
import { resolveInCwd } from '../../../shared/harness/paths';
import { assetResultPaths, pathsFromToolInput } from '../claude/adapter';
import { codexToolItem, CallSchema, OutputSchema } from './codexRolloutItems';

/** A shell command that may have written files or committed. */
export interface ShellCommand {
  text: string;
  /** The folder it started in; '' when the record does not say. */
  cwd: string;
  /** Epoch ms; `end` is absent while no result was recorded. */
  start: number;
  end?: number;
  commits: boolean;
  /** Its output, kept for commits only (their printed ids and subjects). */
  out: string;
}

export interface SessionEvidence {
  /** Files written by edit tools (absolute) with the time of the first write. */
  edits: Map<string, number>;
  commands: ShellCommand[];
  /** Every shell command the session ran, whatever it did. */
  ran: number;
}

const CHUNK = 1 << 20;
const TEXT_MAX = 200_000;
const OUT_MAX = 8000;
const FILES_KEPT = 400;

// A redirect to a file (not `2>&1`, not /dev/null), an in-place edit, a move, a patch
// or a script that opens a file for writing.
const WRITES =
  /(?:^|[^<>&\d=-])\d?>>?\s*(?!\s|&|\/dev\/null|\|)|\btee\b|\b(?:sed|perl)\s+(?:-\S+\s+)*-\w*i|\b(?:cp|mv|rm|touch|ln|install|patch|rsync|ditto)\s|\bgit\b[^\n;|&]*\s(?:apply|checkout|restore|rm|mv|am|cherry-pick|revert|worktree)\b|write_text|write_bytes|writeFile|\bopen\([^)]*,\s*(?:mode\s*=\s*)?['"][wax]|--write\b|--fix\b/;
const COMMITS = /\bgit\b[^\n;|&]*\s(?:commit|cherry-pick|revert|am)\b/;

export function mayWrite(command: string): boolean {
  return WRITES.test(command);
}
export function mayCommit(command: string): boolean {
  return COMMITS.test(command);
}

const RecordSchema = z.object({
  type: z.string(),
  timestamp: z.string().optional().catch(undefined),
  cwd: z.string().optional().catch(undefined),
  message: z
    .object({ content: z.union([z.string(), z.array(z.unknown())]) })
    .optional()
    .catch(undefined),
  payload: z.unknown().optional(),
});
const ToolUseSchema = z.object({
  type: z.literal('tool_use'),
  id: z.string(),
  name: z.string(),
  input: z.record(z.string(), z.unknown()),
});
const ToolResultSchema = z.object({
  type: z.literal('tool_result'),
  tool_use_id: z.string(),
  is_error: z.boolean().optional().catch(undefined),
  content: z.unknown().optional(),
});
const TextSchema = z.object({ text: z.string() });
const CodexMetaSchema = z.object({ cwd: z.string() });

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .flatMap((b) => {
      const t = TextSchema.safeParse(b);
      return t.success ? [t.data.text] : [];
    })
    .join('\n');
}

/** Folds the records of one transcript file. */
export class EvidenceReader {
  /** File writes by tool id; `ok` is false once the result says it failed. */
  readonly writes = new Map<
    string,
    { name: string; cwd: string; paths: string[]; at: number; ok: boolean }
  >();
  readonly commands = new Map<string, ShellCommand>();
  readonly shell = new Set<string>();
  /** The folder of a Codex rollout (its records do not repeat it). */
  private cwd = '';

  line(raw: string): void {
    // Most of a transcript is text and bookkeeping: skip it unparsed.
    if (
      !raw.includes('"tool_use"') &&
      !raw.includes('"tool_result"') &&
      !raw.includes('_call') &&
      !raw.includes('"cwd"')
    )
      return;
    if (raw.startsWith('{"type":"api-request')) return;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return; // a line cut short by a crash
    }
    const r = RecordSchema.safeParse(json);
    if (!r.success) return;
    const at = Date.parse(r.data.timestamp ?? '') || 0;
    if (r.data.type === 'assistant' || r.data.type === 'user') {
      const content = r.data.message?.content;
      if (!Array.isArray(content)) return;
      for (const b of content) this.claude(b, at, r.data.cwd ?? '');
    } else this.codex(r.data.type, r.data.payload, at);
  }

  private use(
    id: string,
    name: string,
    input: Record<string, unknown>,
    paths: string[],
    at: number,
    cwd: string,
  ): void {
    const text = input.command;
    if (name === 'Bash' && typeof text === 'string') {
      this.shell.add(id);
      const commits = mayCommit(text);
      if (!commits && !mayWrite(text)) return;
      this.commands.set(id, {
        text: text.slice(0, TEXT_MAX),
        cwd,
        start: at,
        commits,
        out: '',
      });
      return;
    }
    if (paths.length > 0 || name.startsWith(ASSET_TOOL_PREFIX))
      this.writes.set(id, { name, cwd, paths, at, ok: true });
  }

  private result(id: string, text: string, failed: boolean, at: number): void {
    const c = this.commands.get(id);
    if (c !== undefined) {
      c.end = at;
      if (c.commits) c.out = text.slice(0, OUT_MAX);
      return;
    }
    const w = this.writes.get(id);
    if (w === undefined) return;
    if (failed) w.ok = false;
    else if (w.name.startsWith(ASSET_TOOL_PREFIX))
      w.paths = assetResultPaths(text, false, w.cwd);
  }

  private claude(b: unknown, at: number, cwd: string): void {
    const u = ToolUseSchema.safeParse(b);
    if (u.success) {
      const { id, name, input } = u.data;
      this.use(id, name, input, pathsFromToolInput(name, input, cwd), at, cwd);
      return;
    }
    const r = ToolResultSchema.safeParse(b);
    if (r.success)
      this.result(
        r.data.tool_use_id,
        textOf(r.data.content),
        r.data.is_error === true,
        at,
      );
  }

  private codex(type: string, payload: unknown, at: number): void {
    if (type === 'session_meta' || type === 'turn_context') {
      const m = CodexMetaSchema.safeParse(payload);
      if (m.success) this.cwd = m.data.cwd;
      return;
    }
    const c = CallSchema.safeParse(payload);
    if (c.success) {
      const it = codexToolItem(c.data, 0);
      const paths = it.paths.map((p) => resolveInCwd(p, this.cwd));
      this.use(it.id, it.name, it.input, paths, at, this.cwd);
      return;
    }
    const o = OutputSchema.safeParse(payload);
    if (o.success)
      this.result(o.data.call_id, textOf(o.data.output), false, at);
  }
}

interface FileState {
  offset: number;
  rest: Buffer;
  reader: EvidenceReader;
}
const files = new Map<string, FileState>();

async function readFileEvidence(path: string): Promise<EvidenceReader> {
  const size = (await stat(path)).size;
  let s = files.get(path);
  // Shorter than what was read: rewritten, so start again.
  if (s === undefined || size < s.offset)
    s = { offset: 0, rest: Buffer.alloc(0), reader: new EvidenceReader() };
  files.delete(path);
  files.set(path, s);
  if (size > s.offset) {
    const fh = await open(path, 'r');
    try {
      while (s.offset < size) {
        const buf = Buffer.alloc(Math.min(CHUNK, size - s.offset));
        const { bytesRead } = await fh.read(buf, 0, buf.length, s.offset);
        if (bytesRead === 0) break;
        s.offset += bytesRead;
        const all = Buffer.concat([s.rest, buf.subarray(0, bytesRead)]);
        let from = 0;
        for (;;) {
          const nl = all.indexOf(10, from);
          if (nl < 0) break;
          s.reader.line(all.toString('utf8', from, nl));
          from = nl + 1;
        }
        s.rest = Buffer.from(all.subarray(from));
      }
    } finally {
      await fh.close();
    }
  }
  for (const k of files.keys()) {
    if (files.size <= FILES_KEPT) break;
    files.delete(k);
  }
  return s.reader;
}

export function claudeConfigDir(): string {
  const custom = process.env.CLAUDE_CONFIG_DIR?.trim();
  return custom !== undefined && custom !== ''
    ? custom
    : join(homedir(), '.claude');
}

/** The session's transcript and those of its sub-agents; [] when it has none. */
export async function claudeTranscripts(
  configDir: string,
  sessionId: string,
): Promise<string[]> {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(sessionId)) return [];
  const projects = join(configDir, 'projects');
  const names = await readdir(projects).catch(() => []);
  for (const n of names) {
    const main = join(projects, n, `${sessionId}.jsonl`);
    if ((await stat(main).catch(() => null))?.isFile() !== true) continue;
    const dir = join(projects, n, sessionId, 'subagents');
    const subs = await readdir(dir).catch(() => []);
    return [
      main,
      ...subs.filter((f) => f.endsWith('.jsonl')).map((f) => join(dir, f)),
    ];
  }
  return [];
}

// Two calls at once (Code and Changes opening together) must not both advance a file.
let queue: Promise<unknown> = Promise.resolve();

/** Everything the transcripts say was written. */
export function readEvidence(paths: string[]): Promise<SessionEvidence> {
  const next = queue.then(async () => {
    const out: SessionEvidence = { edits: new Map(), commands: [], ran: 0 };
    for (const p of paths) {
      let r: EvidenceReader;
      try {
        r = await readFileEvidence(p);
      } catch (e) {
        console.warn('sessionEvidence: reading a transcript failed', e);
        continue;
      }
      out.ran += r.shell.size;
      out.commands.push(...r.commands.values());
      for (const w of r.writes.values()) {
        if (!w.ok) continue;
        for (const f of w.paths) {
          const had = out.edits.get(f);
          if (had === undefined || w.at < had) out.edits.set(f, w.at);
        }
      }
    }
    return out;
  });
  queue = next.catch(() => undefined);
  return next;
}
