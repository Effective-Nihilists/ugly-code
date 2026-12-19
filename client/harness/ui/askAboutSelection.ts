// Builds the prompt that "Explain" and "Ask" put into the composer for a code selection.
// The user reviews it and presses Send, so the text is plain and the code is verbatim.
import { isInside, normalize } from '../assets/sessionAssets';

export const MAX_CODE_LINES = 400;
export const MAX_CODE_CHARS = 20_000;

const LANG_BY_EXT: Record<string, string> = {
  ts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  jsx: 'jsx',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  css: 'css',
  scss: 'scss',
  html: 'html',
  htm: 'html',
  xml: 'xml',
  md: 'markdown',
  markdown: 'markdown',
  py: 'python',
  rb: 'ruby',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cs: 'csharp',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'toml',
  sql: 'sql',
  php: 'php',
  swift: 'swift',
  vue: 'vue',
  svelte: 'svelte',
};

export function languageForExt(path: string): string {
  const base = path.slice(path.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return LANG_BY_EXT[base.slice(dot + 1).toLowerCase()] ?? '';
}

function displayPath(path: string, cwd: string | undefined): string {
  if (cwd === undefined || !path.startsWith('/') || !isInside(path, cwd))
    return path;
  const rel = normalize(path).slice(normalize(cwd).length).replace(/^\/+/, '');
  return rel === '' ? path : rel;
}

/** One more backtick than the longest run in the code, never fewer than three. */
function fenceFor(code: string): string {
  let longest = 0;
  for (const m of code.matchAll(/`+/g))
    longest = Math.max(longest, m[0].length);
  return '`'.repeat(Math.max(3, longest + 1));
}

function capCode(code: string): {
  text: string;
  cut: number;
  dropped: boolean;
} {
  const lines = code.split('\n');
  const kept: string[] = [];
  let chars = 0;
  for (const line of lines) {
    if (kept.length >= MAX_CODE_LINES) break;
    const room = MAX_CODE_CHARS - chars - (kept.length > 0 ? 1 : 0);
    if (line.length > room) {
      if (kept.length === 0) kept.push(line.slice(0, MAX_CODE_CHARS));
      break;
    }
    kept.push(line);
    chars += line.length + (kept.length > 1 ? 1 : 0);
  }
  const text = kept.join('\n');
  return {
    text,
    cut: lines.length - kept.length,
    dropped: text.length < code.length,
  };
}

export function selectionPrompt(
  path: string,
  startLine: number,
  endLine: number,
  code: string,
  question: string,
  cwd?: string,
): string {
  const shown = displayPath(path, cwd);
  const head =
    startLine === endLine
      ? `About ${shown} line ${startLine}:`
      : `About ${shown} lines ${startLine}-${endLine}:`;
  const { text, cut, dropped } = capCode(code);
  const fence = fenceFor(text);
  const out = [head, `${fence}${languageForExt(path)}`, text, fence];
  if (cut > 0 || dropped) out.push(`(selection truncated, ${cut} more lines)`);
  out.push(question);
  return out.join('\n');
}
