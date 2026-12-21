// The `@ai` comment marker: finding comments in file text and choosing the
// comment syntax for a file. Pure text, no I/O.

export const AI_OPENERS = [
  '//',
  '#',
  '--',
  ';',
  '%',
  '/*',
  '{/*',
  '<!--',
] as const;
export type AiOpener = (typeof AI_OPENERS)[number];

export interface AiMatch {
  /** 1-based line of the opener. */
  line: number;
  /** Last line of the comment (continuations or block close), at most line + 19. */
  endLine: number;
  opener: AiOpener;
  /** Text after "@ai" and an optional ":", continuation lines joined by single spaces, closers stripped. */
  body: string;
  /** The exact lines line..endLine, without EOL. */
  rawLines: string[];
}

export type CommentStyle =
  | { kind: 'line'; open: '//' | '#' | '--' | ';' | '%' }
  | { kind: 'block'; open: '/*' | '{/*' | '<!--'; close: '*/' | '*/}' | '-->' };

const MAX_COMMENT_LINES = 20;

// Alternation order matters: `{/*` before `/*`, `//` before `/*`.
const AI_RE = /(^|\s)(\{\/\*|\/\/|\/\*|<!--|#|--|;|%)\s*@ai(?=[\s:]|$)/;

const CLOSERS: Record<'/*' | '{/*' | '<!--', '*/' | '*/}' | '-->'> = {
  '/*': '*/',
  '{/*': '*/}',
  '<!--': '-->',
};

function isBlockOpener(o: AiOpener): o is '/*' | '{/*' | '<!--' {
  return o === '/*' || o === '{/*' || o === '<!--';
}

function joinBody(parts: string[]): string {
  return parts
    .map((p) => p.trim())
    .filter((p) => p !== '')
    .join(' ');
}

/** Text after "@ai" (and an optional ":") on the matched line. */
function afterMarker(line: string, m: RegExpExecArray): string {
  const rest = line.slice(m.index + m[0].length);
  return rest.replace(/^\s*:/, '');
}

// Exclude examples inside quoted JS/TS strings and Markdown inline code.
// Keep scanning the same line for a real trailing comment after the example.
function marker(
  line: string,
  script: boolean,
  markdown: boolean,
): RegExpExecArray | null {
  const first = AI_RE.exec(line);
  if (!first || (!script && !markdown)) return first;
  let quote = '';
  let i = 0;
  for (const match of line.matchAll(new RegExp(AI_RE, 'g'))) {
    for (; i < match.index; i++) {
      const c = line.charAt(i);
      if (quote) {
        if (c === '\\') i++;
        else if (c === quote) quote = '';
      } else if (c === '`' || (script && (c === "'" || c === '"'))) quote = c;
    }
    if (!quote) return match;
  }
  return null;
}

export function findAiComments(text: string, path = ''): AiMatch[] {
  const script = /\.[cm]?[jt]sx?$/i.test(path);
  const markdown = /\.mdx?$/i.test(path);
  const lines = text.split(/\r?\n/);
  const out: AiMatch[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    const m = marker(line, script, markdown);
    if (!m) {
      i++;
      continue;
    }
    const opener = m[2] as AiOpener;
    const first = afterMarker(line, m);
    const parts: string[] = [];
    let end = i;
    if (isBlockOpener(opener)) {
      const closer = CLOSERS[opener];
      const at = first.indexOf(closer);
      if (at >= 0) {
        parts.push(first.slice(0, at));
      } else {
        parts.push(first);
        for (
          let j = i + 1;
          j < lines.length && j < i + MAX_COMMENT_LINES;
          j++
        ) {
          end = j;
          const l = lines[j] ?? '';
          const c = l.indexOf(closer);
          if (c >= 0) {
            parts.push(l.slice(0, c).replace(/^\s*\*+/, ''));
            break;
          }
          parts.push(l.replace(/^\s*\*+/, ''));
        }
      }
    } else {
      parts.push(first);
      for (let j = i + 1; j < lines.length && j < i + MAX_COMMENT_LINES; j++) {
        const l = lines[j] ?? '';
        const t = l.trimStart();
        if (!t.startsWith(opener) || AI_RE.test(l)) break;
        parts.push(t.slice(opener.length));
        end = j;
      }
    }
    out.push({
      line: i + 1,
      endLine: end + 1,
      opener,
      body: joinBody(parts),
      rawLines: lines.slice(i, end + 1),
    });
    i = end + 1;
  }
  return out;
}

const LINE = (open: '//' | '#' | '--' | ';' | '%'): CommentStyle => ({
  kind: 'line',
  open,
});
const SLASH: CommentStyle = LINE('//');
const HASH: CommentStyle = LINE('#');
const CSS: CommentStyle = { kind: 'block', open: '/*', close: '*/' };
const JSX: CommentStyle = { kind: 'block', open: '{/*', close: '*/}' };
const HTML: CommentStyle = { kind: 'block', open: '<!--', close: '-->' };

export function styleFromOpener(o: AiOpener): CommentStyle {
  switch (o) {
    case '/*':
      return CSS;
    case '{/*':
      return JSX;
    case '<!--':
      return HTML;
    default:
      return LINE(o);
  }
}

const SLASH_EXTS = new Set(
  'ts js mjs cjs go rs java kt swift c h cpp cs dart php scss less jsonc json5'.split(
    ' ',
  ),
);
const HASH_EXTS = new Set(
  'py rb sh bash zsh yaml yml toml r pl ini conf'.split(' '),
);
const DASH_EXTS = new Set('sql lua hs'.split(' '));
const HTML_EXTS = new Set('md mdx html htm xml svg'.split(' '));
const SEMI_EXTS = new Set('clj lisp el asm'.split(' '));
// `.m` is Objective-C as often as MATLAB: unknown, so the UI asks.
const PCT_EXTS = new Set('tex erl'.split(' '));
const NONE_EXTS = new Set(
  (
    'csv tsv png jpg jpeg gif webp avif heic bmp ico tif tiff psd pdf zip gz tgz tar bz2 xz 7z rar ' +
    'woff woff2 ttf otf eot mp3 mp4 m4a mov wav ogg webm flac avi wasm so dylib dll exe bin class jar ' +
    'o a node sqlite sqlite3 db glb gltf'
  ).split(' '),
);
const LOCKFILES = new Set([
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'Cargo.lock',
  'poetry.lock',
]);

function vueSection(lines: string[], beforeLine: number): CommentStyle {
  const tagRe = /<(\/?)(script|style)\b/gi;
  let last: 'script' | 'style' | null = null;
  const upto = Math.min(Math.max(beforeLine - 1, 0), lines.length);
  for (let i = 0; i < upto; i++) {
    for (const m of (lines[i] ?? '').matchAll(tagRe)) {
      last = m[1] === '/' ? null : (m[2].toLowerCase() as 'script' | 'style');
    }
  }
  if (last === 'script') return SLASH;
  if (last === 'style') return CSS;
  return HTML;
}

/** The line ends a JS expression slot, so markup that follows is an expression, not a child. */
const EXPR_END = /(\(|\[|\{|=>|\?|:|&&|\|\||=|,|;|\breturn)$/;
/** Markup: `<` then a letter, `/` (a closing tag) or `>` (a fragment). */
const MARKUP = /^<[A-Za-z/>]/;
/** An attribute line that closes its tag: `onClick={x}>`, `disabled />`. */
const ATTR_CLOSE = /^[A-Za-z_$][\w$.:-]*(=(\{.*\}|"[^"]*"|'[^']*'))?\s*\/?>$/;
/** Looks like a statement or a type member rather than JSX text. */
const CODE_LIKE = /[=;]|^[\w$.]+\??\s*:|^[\w$.]+\s*\(/;

/** The previous line leaves us between JSX children. */
function closesJsx(prev: string): boolean {
  if (prev.endsWith('=>')) return false;
  if (MARKUP.test(prev) && prev.endsWith('>')) return true;
  if (prev === '>' || prev === '/>') return true;
  if (ATTR_CLOSE.test(prev)) return true;
  // `)}` closing a `{cond && (...)}` child, or a `{expr}` child line.
  return prev.endsWith(')}') || /^\{.*\}$/.test(prev);
}

function jsxStyle(lines: string[], beforeLine: number): CommentStyle {
  const target = (lines[beforeLine - 1] ?? '').trim();
  if (target.startsWith('</')) return JSX;
  let prev = '';
  for (let i = Math.min(beforeLine - 2, lines.length - 1); i >= 0; i--) {
    prev = (lines[i] ?? '').trim();
    if (prev !== '') break;
  }
  if (prev === '') return SLASH;
  if (MARKUP.test(target)) {
    // Markup right after `(`, `=>`, `?`, `&&`, `return`... is an expression: `//` is valid there.
    return EXPR_END.test(prev) ? SLASH : JSX;
  }
  if (!closesJsx(prev)) return SLASH;
  // Between children: an expression child or text takes the brace form; anything that looks
  // like code stays `//` (prefer a visible comment over a syntax error).
  return target.startsWith('{') || !CODE_LIKE.test(target) ? JSX : SLASH;
}

const TEMPLATE_EXTS = new Set('ts tsx js jsx mjs cjs mts cts'.split(' '));

/** True when an odd number of unescaped backticks come before `beforeLine`: the line is inside
 *  a template literal, and a comment there would become part of the string. A heuristic: it
 *  does not skip backticks inside quotes or comments. */
function insideTemplate(lines: string[], beforeLine: number): boolean {
  let open = false;
  const upto = Math.min(Math.max(beforeLine - 1, 0), lines.length);
  for (let i = 0; i < upto; i++) {
    const l = lines[i] ?? '';
    for (let j = l.indexOf('`'); j >= 0; j = l.indexOf('`', j + 1)) {
      let k = j - 1;
      while (k >= 0 && l.charAt(k) === '\\') k--;
      if ((j - 1 - k) % 2 === 0) open = !open;
    }
  }
  return open;
}

export function commentStyleFor(
  path: string,
  lines: string[],
  beforeLine: number,
): CommentStyle | 'none' | 'unknown' {
  const norm = path.replace(/\\/g, '/');
  const base = norm.slice(norm.lastIndexOf('/') + 1);
  if (LOCKFILES.has(base)) return 'none';
  if (
    base === 'Dockerfile' ||
    base === 'Makefile' ||
    base === '.gitignore' ||
    base === '.env.example'
  ) {
    return HASH;
  }
  const dot = base.lastIndexOf('.');
  const ext =
    dot > 0
      ? base.slice(dot + 1).toLowerCase()
      : base.startsWith('.')
        ? base.slice(1).toLowerCase()
        : '';
  if (ext === 'json') {
    const lower = base.toLowerCase();
    if (
      /^tsconfig.*\.json$/.test(lower) ||
      lower === 'jsconfig.json' ||
      lower === 'devcontainer.json' ||
      lower === '.devcontainer.json' ||
      norm.startsWith('.vscode/') ||
      norm.includes('/.vscode/')
    ) {
      return SLASH;
    }
    return 'none';
  }
  if (TEMPLATE_EXTS.has(ext) && insideTemplate(lines, beforeLine))
    return 'none';
  if (ext === 'tsx' || ext === 'jsx') return jsxStyle(lines, beforeLine);
  if (ext === 'vue' || ext === 'svelte') return vueSection(lines, beforeLine);
  if (ext === 'css') return CSS;
  if (SLASH_EXTS.has(ext)) return SLASH;
  if (HASH_EXTS.has(ext)) return HASH;
  if (DASH_EXTS.has(ext)) return LINE('--');
  if (HTML_EXTS.has(ext)) return HTML;
  if (SEMI_EXTS.has(ext)) return LINE(';');
  if (PCT_EXTS.has(ext)) return LINE('%');
  if (NONE_EXTS.has(ext)) return 'none';
  return 'unknown';
}

export * from './aiCommentsMessage';
