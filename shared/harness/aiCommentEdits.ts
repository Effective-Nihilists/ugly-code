// Insert, edit and remove `@ai` comments as pure text transforms. No I/O: the
// caller reads the file, calls one of these, and writes `text` back.

import {
  findAiComments,
  styleFromOpener,
  type CommentStyle,
} from './aiComments';

const MAX_COMMENT_LINES = 20;
const QUOTE_MAX = 60;

export type EditResult =
  | { ok: true; text: string; lines: string[] }
  | { ok: false; reason: 'expect' | 'changed' | 'range' | 'trailing' };

function leadingWhitespace(s: string): string {
  return /^[ \t]*/.exec(s)?.[0] ?? '';
}

function bodyLines(body: string): string[] {
  const parts = body
    .split(/\r\n|[\n\r\u0085\u2028\u2029]/)
    .map((l) => l.trim())
    .filter((l) => l !== '');
  if (parts.length === 0) return [''];
  if (parts.length > MAX_COMMENT_LINES) {
    // The scanner stops at 20 lines; fold the overflow into the last one.
    const head = parts.slice(0, MAX_COMMENT_LINES - 1);
    return [...head, parts.slice(MAX_COMMENT_LINES - 1).join(' ')];
  }
  return parts;
}

function safeForBlock(s: string, open: string): string {
  if (open === '<!--') {
    // XML and SVG forbid `--` anywhere inside a comment, which also covers `-->`.
    let out = s;
    while (out.includes('--')) out = out.replace(/--/g, '- -');
    return out.replace(/\*\//g, '* /');
  }
  return s.replace(/\*\//g, '* /').replace(/-->/g, '-- >');
}

/** The comment's lines (no EOL). Multi-line: continuation lines or one block. */
export function aiCommentLines(
  style: CommentStyle,
  indent: string,
  body: string,
): string[] {
  const parts = bodyLines(body);
  if (style.kind === 'line') {
    return parts.map((p, i) =>
      i === 0
        ? `${indent}${style.open} @ai ${p}`.trimEnd()
        : `${indent}${style.open} ${p}`,
    );
  }
  const safe = parts.map((p) => safeForBlock(p, style.open));
  const cont = style.open === '<!--' ? '   ' : ' * ';
  const last = safe.length - 1;
  return safe.map((p, i) => {
    let line =
      i === 0 ? `${indent}${style.open} @ai ${p}` : `${indent}${cont}${p}`;
    if (i === last) line = `${line} ${style.close}`;
    return line.replace(/ {2,}(\*\/\}?|-->)$/, ' $1');
  });
}

export function aiBody(o: {
  text: string;
  rangeLines?: number;
  removedQuote?: string;
}): string {
  let out = o.text.trim();
  if (o.rangeLines !== undefined && o.rangeLines > 1) {
    out = `${out} (next ${o.rangeLines} lines)`;
  }
  if (o.removedQuote !== undefined && o.removedQuote !== '') {
    const q = o.removedQuote.replace(/\s+/g, ' ').trim().slice(0, QUOTE_MAX);
    out = `(about removed: "${q}") ${out}`;
  }
  return out;
}

interface Segments {
  /** Each line with its own EOL ('' for an unterminated last line). */
  segs: string[];
  lines: string[];
  eol: string;
}

function segment(file: string): Segments {
  const segs = file.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const lines = segs.map((s) => s.replace(/\r?\n$/, ''));
  return { segs, lines, eol: file.includes('\r\n') ? '\r\n' : '\n' };
}

/** Replace `count` lines at 0-based `start` with `news` (no EOL), keeping the rest byte-identical. */
function splice(
  s: Segments,
  start: number,
  count: number,
  news: string[],
): EditResult {
  const { segs, eol } = s;
  const out: string[] = segs.slice(0, start);
  const lastOld = count > 0 ? (segs[start + count - 1] ?? '') : '';
  // Appending after an unterminated last line: terminate it, and leave the new tail unterminated.
  const appendUnterminated =
    count === 0 &&
    start === segs.length &&
    start > 0 &&
    !(segs[start - 1] ?? '').endsWith('\n');
  if (appendUnterminated) out[start - 1] = `${out[start - 1] ?? ''}${eol}`;
  const tailUnterminated =
    appendUnterminated || (count > 0 && !lastOld.endsWith('\n'));
  news.forEach((l, i) => {
    out.push(i === news.length - 1 && tailUnterminated ? l : `${l}${eol}`);
  });
  out.push(...segs.slice(start + count));
  return {
    ok: true,
    text: out.join(''),
    lines: [
      ...s.lines.slice(0, start),
      ...news,
      ...s.lines.slice(start + count),
    ],
  };
}

export function insertAiComment(
  file: string,
  beforeLine: number,
  expectLine: string,
  style: CommentStyle,
  body: string,
): EditResult {
  const s = segment(file);
  if (
    !Number.isInteger(beforeLine) ||
    beforeLine < 1 ||
    beforeLine > s.lines.length + 1
  ) {
    return { ok: false, reason: 'range' };
  }
  const target = s.lines[beforeLine - 1] ?? '';
  if (target !== expectLine) return { ok: false, reason: 'expect' };
  return splice(
    s,
    beforeLine - 1,
    0,
    aiCommentLines(style, leadingWhitespace(target), body),
  );
}

const FIRST_OPENER_RE =
  /(^|\s)(\{\/\*|\/\/|\/\*|<!--|#|--|;|%)\s*@ai(?=[\s:]|$)/;

/** True when the comment's first line has code before the opener (`x(); // @ai why`). Such a
 *  match may sit inside a string or a file that cannot hold comments, so ugly-code never edits
 *  or removes it: the user edits it in the file. */
export function codeBeforeOpener(firstLine: string): boolean {
  const m = FIRST_OPENER_RE.exec(firstLine);
  return m !== null && firstLine.slice(0, m.index).trim() !== '';
}

/** Locate the comment at `at` and check it is unchanged. */
function locate(
  s: Segments,
  at: { line: number; rawLines: string[] },
): {
  start: number;
  first: string;
  prefix: string;
  suffix: string;
  style: CommentStyle;
} | null {
  const start = at.line - 1;
  if (start < 0 || at.rawLines.length === 0) return null;
  for (let i = 0; i < at.rawLines.length; i++) {
    if (s.lines[start + i] !== at.rawLines[i]) return null;
  }
  const first = at.rawLines[0] ?? '';
  const m = FIRST_OPENER_RE.exec(first);
  const all = findAiComments(at.rawLines.join('\n'));
  const found = all[0];
  if (
    !m ||
    all.length === 0 ||
    found.line !== 1 ||
    found.endLine !== at.rawLines.length
  ) {
    return null;
  }
  const style = styleFromOpener(found.opener);
  const prefix = first.slice(0, m.index + m[1].length);
  let suffix = '';
  if (style.kind === 'block') {
    // The scanner caps a block at 20 lines; an unclosed prefix is not a whole comment.
    const lastIdx = at.rawLines.length - 1;
    const last = at.rawLines[lastIdx] ?? '';
    const from = lastIdx === 0 ? m.index + m[0].length : 0;
    const c = last.indexOf(style.close, from);
    if (c < 0) return null;
    suffix = last.slice(c + style.close.length);
  }
  return { start, first, prefix, suffix, style };
}

export function editAiComment(
  file: string,
  at: { line: number; rawLines: string[] },
  body: string,
): EditResult {
  const s = segment(file);
  const loc = locate(s, at);
  if (!loc) return { ok: false, reason: 'changed' };
  if (loc.prefix.trim() !== '') return { ok: false, reason: 'trailing' };
  const indent = leadingWhitespace(loc.first);
  const news = aiCommentLines(loc.style, indent, body);
  if (loc.suffix !== '') {
    news[news.length - 1] = `${news[news.length - 1] ?? ''}${loc.suffix}`;
  }
  return splice(s, loc.start, at.rawLines.length, news);
}

export function removeAiComment(
  file: string,
  at: { line: number; rawLines: string[] },
): EditResult {
  const s = segment(file);
  const loc = locate(s, at);
  if (!loc) return { ok: false, reason: 'changed' };
  if (loc.prefix.trim() !== '') return { ok: false, reason: 'trailing' };
  if (loc.suffix.trim() !== '') {
    return splice(s, loc.start, at.rawLines.length, [
      `${loc.prefix}${loc.suffix.trimStart()}`,
    ]);
  }
  return splice(s, loc.start, at.rawLines.length, []);
}
