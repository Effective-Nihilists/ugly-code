// The index task's narrow @ai comment writes: real path inside the session folder,
// not gitignored, text, unchanged lines checked, temp file beside the target, mtime
// re-checked, atomic rename. The file's own line endings are kept by the transforms.
import {
  chmod,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, basename, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  aiBody,
  editAiComment,
  insertAiComment,
  removeAiComment,
  type EditResult,
} from '../../../shared/harness/aiCommentEdits';
import {
  commentStyleFor,
  styleFromOpener,
} from '../../../shared/harness/aiComments';
import type {
  AiEditRequest,
  AiInsertRequest,
  AiReadFileRequest,
  AiReadFileResult,
  AiRemoveRequest,
  AiWriteResult,
} from '../../../shared/harness/aiCommentSchemas';
import { git } from '../../studio/agent/finish/gitExec';
import { MAX_EDIT_FILE_BYTES, OUTSIDE_NOTE } from '../native/editableFile';
import { resolveInside } from '../native/containment';
import type { AiInsertedRecord } from './aiInserted';

export const FILE_CHANGED = 'The file changed; reload and try again.';
export const MTIME_MOVED = 'File changed, try again.';
export const COMMENT_CHANGED =
  'This comment changed in the file; reload and try again.';
export const NO_COMMENTS =
  'This file cannot hold comments. Ask in chat instead.';
export const TRAILING = 'Edit it in the file';
const IGNORED =
  'This file is ignored by git, so comments are not written to it.';
const TOO_BIG = 'This file is too large to edit.';
const NOT_TEXT = 'This file is not plain text that can be edited safely.';
const ASK_STYLE = 'How do comments start in this file?';
const TOO_BIG_READ = 'This file is too large to show.';

export interface WriteFs {
  realpath(p: string): Promise<string>;
  stat(p: string): Promise<{ mtimeMs: number; size: number; mode: number }>;
  readFile(p: string): Promise<Uint8Array>;
  writeFile(p: string, d: string): Promise<void>;
  chmod(p: string, m: number): Promise<void>;
  rename(a: string, b: string): Promise<void>;
  rm(p: string): Promise<void>;
  isIgnored(repoOrCwd: string, p: string): Promise<boolean>;
}

export function nodeWriteFs(): WriteFs {
  return {
    realpath: (p) => realpath(p),
    stat: async (p) => {
      const s = await stat(p);
      return { mtimeMs: s.mtimeMs, size: s.size, mode: s.mode };
    },
    readFile: (p) => readFile(p),
    writeFile: (p, d) => writeFile(p, d, 'utf8'),
    chmod: (p, m) => chmod(p, m),
    rename: (a, b) => rename(a, b),
    rm: (p) => rm(p, { force: true }),
    // Exit 0 = ignored; 1 = not; 128 (not a repository) also means not ignored.
    isIgnored: async (dir, p) =>
      (await git(dir, ['check-ignore', '-q', '--', p])).code === 0,
  };
}

const fail = (error: string): AiWriteResult => ({ ok: false, error });

interface Loaded {
  real: string;
  text: string;
  before: { mtimeMs: number; size: number; mode: number };
}

async function load(
  fs: WriteFs,
  cwd: string,
  path: string,
): Promise<Loaded | AiWriteResult> {
  const real = await resolveInside(path, cwd, (p) => fs.realpath(p));
  if (real === null) return fail(OUTSIDE_NOTE);
  if (await fs.isIgnored(dirname(real), real)) return fail(IGNORED);
  const before = await fs.stat(real);
  if (before.size > MAX_EDIT_FILE_BYTES) return fail(TOO_BIG);
  const bytes = await fs.readFile(real);
  if (bytes.length > MAX_EDIT_FILE_BYTES) return fail(TOO_BIG);
  if (bytes.includes(0)) return fail(NOT_TEXT);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return fail(NOT_TEXT);
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return fail(NOT_TEXT);
  }
  return { real, text, before };
}

function isLoaded(x: Loaded | AiWriteResult): x is Loaded {
  return 'real' in x;
}

async function commit(
  fs: WriteFs,
  l: Loaded,
  next: string,
): Promise<AiWriteResult | null> {
  const tmp = join(
    dirname(l.real),
    `.${basename(l.real)}.ugly-code-${randomBytes(6).toString('hex')}.tmp`,
  );
  try {
    await fs.writeFile(tmp, next);
    await fs.chmod(tmp, l.before.mode & 0o7777);
    const after = await fs.stat(l.real);
    if (after.mtimeMs !== l.before.mtimeMs || after.size !== l.before.size) {
      await fs.rm(tmp);
      return fail(MTIME_MOVED);
    }
    await fs.rename(tmp, l.real);
    return null;
  } catch (e) {
    await fs.rm(tmp).catch(() => undefined);
    return fail(e instanceof Error ? e.message : String(e));
  }
}

function reasonError(r: Extract<EditResult, { ok: false }>): string {
  if (r.reason === 'trailing') return TRAILING;
  return r.reason === 'changed' ? COMMENT_CHANGED : FILE_CHANGED;
}

/** Edit and remove refuse a file (or a spot) that cannot hold comments, like insert does:
 *  a match there is data, not a comment. */
function noComments(path: string, text: string, line: number): boolean {
  return commentStyleFor(path, text.split(/\r?\n/), line) === 'none';
}

export async function aiInsert(
  fs: WriteFs,
  r: AiInsertRequest,
  inserted: AiInsertedRecord,
): Promise<AiWriteResult> {
  const l = await load(fs, r.cwd, r.path);
  if (!isLoaded(l)) return l;
  const found = commentStyleFor(r.path, l.text.split(/\r?\n/), r.beforeLine);
  if (found === 'none')
    return { ok: false, error: NO_COMMENTS, askInChat: true };
  let style;
  if (found === 'unknown') {
    if (r.opener === undefined) return fail(ASK_STYLE);
    style = styleFromOpener(r.opener);
  } else {
    style = found;
  }
  const body = aiBody({
    text: r.text,
    rangeLines: r.rangeLines,
    removedQuote: r.removedQuote,
  });
  const t = insertAiComment(l.text, r.beforeLine, r.expectLine, style, body);
  if (!t.ok) return fail(reasonError(t));
  const err = await commit(fs, l, t.text);
  if (err) return err;
  inserted.note(r.path, body, Date.now());
  inserted.note(l.real, body, Date.now());
  return { ok: true, line: r.beforeLine };
}

export async function aiEdit(
  fs: WriteFs,
  r: AiEditRequest,
  inserted: AiInsertedRecord,
): Promise<AiWriteResult> {
  const l = await load(fs, r.cwd, r.path);
  if (!isLoaded(l)) return l;
  if (noComments(r.path, l.text, r.line))
    return { ok: false, error: NO_COMMENTS, askInChat: true };
  const t = editAiComment(
    l.text,
    { line: r.line, rawLines: r.rawLines },
    r.text,
  );
  if (!t.ok) return fail(reasonError(t));
  const err = await commit(fs, l, t.text);
  if (err) return err;
  inserted.note(r.path, r.text, Date.now());
  inserted.note(l.real, r.text, Date.now());
  return { ok: true, line: r.line };
}

export async function aiRemove(
  fs: WriteFs,
  r: AiRemoveRequest,
): Promise<AiWriteResult> {
  const l = await load(fs, r.cwd, r.path);
  if (!isLoaded(l)) return l;
  if (noComments(r.path, l.text, r.line))
    return { ok: false, error: NO_COMMENTS, askInChat: true };
  const t = removeAiComment(l.text, { line: r.line, rawLines: r.rawLines });
  if (!t.ok) return fail(reasonError(t));
  const err = await commit(fs, l, t.text);
  if (err) return err;
  return { ok: true, line: r.line };
}

/** Reads at most maxBytes; a bigger file returns its first lines up to a line boundary. */
export async function aiReadFile(
  fs: WriteFs,
  r: AiReadFileRequest,
): Promise<AiReadFileResult> {
  const real = await resolveInside(r.path, r.cwd, (p) => fs.realpath(p));
  if (real === null) return { ok: false, error: OUTSIDE_NOTE };
  try {
    const st = await fs.stat(real);
    let bytes = await fs.readFile(real);
    if (bytes.length > r.maxBytes) {
      const head = bytes.subarray(0, r.maxBytes);
      const nl = head.lastIndexOf(10);
      if (nl < 0) return { ok: false, error: TOO_BIG_READ };
      bytes = head.subarray(0, nl + 1);
    }
    if (bytes.includes(0)) return { ok: false, error: NOT_TEXT };
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return { ok: false, error: NOT_TEXT };
    }
    return { ok: true, text, mtime: st.mtimeMs };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
