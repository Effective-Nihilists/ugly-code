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

export function findAiComments(text: string): AiMatch[] {
  const lines = text.split(/\r?\n/);
  const out: AiMatch[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    const m = AI_RE.exec(line);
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
const PCT_EXTS = new Set('tex erl m'.split(' '));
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

function jsxStyle(lines: string[], beforeLine: number): CommentStyle {
  const target = (lines[beforeLine - 1] ?? '').trim();
  if (target.startsWith('</')) return JSX;
  for (let i = Math.min(beforeLine - 2, lines.length - 1); i >= 0; i--) {
    const prev = (lines[i] ?? '').trim();
    if (prev === '') continue;
    return prev.endsWith('>') && !prev.endsWith('=>') ? JSX : SLASH;
  }
  return SLASH;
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
