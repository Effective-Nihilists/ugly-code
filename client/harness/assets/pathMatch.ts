// Conservative path detection in assistant prose. This only proposes candidates;
// the UI renders a link only after a stat confirms the file exists.

export interface PathMatch {
  start: number;
  end: number;
  path: string;
}

const KNOWN_EXT = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'svg',
  'avif',
  'md',
  'markdown',
  'html',
  'htm',
  'csv',
  'pdf',
  'mp4',
  'mov',
  'webm',
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'go',
  'rs',
  'rb',
  'java',
  'css',
  'json',
  'sh',
  'yml',
  'yaml',
  'toml',
  'txt',
  'sql',
  'swift',
  'kt',
  'c',
  'h',
  'cpp',
  'xml',
  'lock',
  'log',
]);

function hasKnownExt(seg: string): boolean {
  const dot = seg.lastIndexOf('.');
  if (dot <= 0) return false;
  return KNOWN_EXT.has(seg.slice(dot + 1).toLowerCase());
}

const TOKEN = /[^\s`'"<>()[\]{}|,;]+/g;
const SHAPE = /^(?:\.{1,2}\/|\/)?[\w.+-]+(?:\/[\w.+-]+)*$/;

export function findPaths(text: string): PathMatch[] {
  const out: PathMatch[] = [];
  for (const m of text.matchAll(TOKEN)) {
    let tok = m[0];
    const start = m.index;
    if (tok.includes('://') || tok.includes('@') || /^www\./i.test(tok))
      continue;
    // A line suffix (`:42` or `:42:7`) and trailing sentence punctuation are not part of the path.
    tok = tok
      .replace(/[.:!?]+$/, '')
      .replace(/(?::\d+){1,2}$/, '')
      .replace(/[.:!?]+$/, '');
    if (tok === '' || tok.endsWith('/')) continue;
    if (text.charAt(start + m[0].length) === '(') continue; // a call, not a file
    if (!SHAPE.test(tok)) continue;
    const segs = tok
      .split('/')
      .filter((s) => s !== '' && s !== '.' && s !== '..');
    const last = segs[segs.length - 1] ?? '';
    if (last === '') continue;
    const known = hasKnownExt(last);
    const hasSlash = tok.includes('/');
    if (!hasSlash) {
      if (!known) continue;
    } else if (!known) {
      const prefixed = /^(?:\.{1,2}\/|\/)/.test(tok);
      // Slash paths without a known extension need real depth: two or more segments
      // and either an explicit prefix or two or more slashes ("and/or" is not a path).
      if (segs.length < 2 || (!prefixed && tok.split('/').length < 3)) continue;
    }
    out.push({ start, end: start + tok.length, path: tok });
  }
  return out;
}
