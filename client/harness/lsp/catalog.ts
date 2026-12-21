// Which language server handles a file, where its project root is, and URI
// helpers. Pure: used by the editor page and by the harness-lsp task.
import type { LspServerId } from '../../../shared/harness/lspSchemas';
import { isInside, isWindowsPath } from '../../../shared/harness/paths';

const SERVER_BY_EXT: Record<string, LspServerId> = {
  ts: 'typescript',
  tsx: 'typescript',
  js: 'typescript',
  jsx: 'typescript',
  mjs: 'typescript',
  cjs: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  py: 'pyright',
  pyi: 'pyright',
  css: 'css',
  scss: 'css',
  less: 'css',
  html: 'html',
  htm: 'html',
  json: 'json',
  jsonc: 'json',
  cs: 'csharp',
  go: 'gopls',
  rs: 'rust-analyzer',
  c: 'clangd',
  cc: 'clangd',
  cpp: 'clangd',
  cxx: 'clangd',
  h: 'clangd',
  hh: 'clangd',
  hpp: 'clangd',
  swift: 'sourcekit',
};

const LANGUAGE_BY_EXT: Record<string, string> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescriptreact',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascriptreact',
  py: 'python',
  pyi: 'python',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'html',
  htm: 'html',
  json: 'json',
  jsonc: 'jsonc',
  cs: 'csharp',
  go: 'go',
  rs: 'rust',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  cxx: 'cpp',
  hh: 'cpp',
  hpp: 'cpp',
  swift: 'swift',
};

export const SERVER_LABEL: Record<LspServerId, string> = {
  'typescript': 'TypeScript',
  'pyright': 'Python',
  'css': 'CSS',
  'html': 'HTML',
  'json': 'JSON',
  'csharp': 'C#',
  'gopls': 'Go',
  'rust-analyzer': 'Rust',
  'clangd': 'C/C++',
  'sourcekit': 'Swift',
};

/** Files that mark a project root. `.git` counts for every server too. */
export const ROOT_MARKERS: Record<LspServerId, string[]> = {
  'typescript': ['tsconfig.json', 'jsconfig.json', 'package.json'],
  'pyright': ['pyrightconfig.json', 'pyproject.toml', 'setup.py', 'setup.cfg'],
  'css': [],
  'html': [],
  'json': [],
  'csharp': ['*.csproj', '*.sln'],
  'gopls': ['go.mod'],
  'rust-analyzer': ['Cargo.toml'],
  'clangd': ['compile_commands.json', 'CMakeLists.txt'],
  'sourcekit': [],
};

function extOf(path: string): string {
  const name = path.slice(
    Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1,
  );
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
}

export function serverForPath(path: string): LspServerId | null {
  return SERVER_BY_EXT[extOf(path)] ?? null;
}

export function languageIdForPath(path: string): string {
  return LANGUAGE_BY_EXT[extOf(path)] ?? '';
}

/** A Windows path with backslashes only and a capital drive letter, as VS Code has it. */
function windowsForm(path: string): string {
  return path
    .replace(/\//g, '\\')
    .replace(/^[a-z]:/, (drive) => drive.toUpperCase());
}

function trimSlash(path: string, sep: string): string {
  let p = path;
  while (p.length > 1 && p.endsWith(sep) && !/^[A-Za-z]:\\$/.test(p)) {
    p = p.slice(0, -1);
  }
  return p;
}

function parentOf(dir: string, sep: string): string | null {
  const i = dir.lastIndexOf(sep);
  if (i < 0) return null;
  if (i === 0) return dir.length > 1 ? sep : null;
  // `C:` alone is the drive's current folder; its root keeps the backslash.
  if (/^[A-Za-z]:$/.test(dir.slice(0, i)))
    return dir.length > i + 1 ? dir.slice(0, i + 1) : null;
  return dir.slice(0, i);
}

function hasMarker(entries: string[], markers: string[]): boolean {
  return markers.some((m) =>
    m.startsWith('*')
      ? entries.some((e) => e.endsWith(m.slice(1)))
      : entries.includes(m),
  );
}

/**
 * Walk up from the file's folder; the first folder holding a marker wins.
 * Never goes above sessionRoot, which is also the default.
 */
export async function findRoot(
  io: { readdir(p: string): Promise<string[]> },
  filePath: string,
  sessionRoot: string,
  serverId: LspServerId,
): Promise<string> {
  const win = isWindowsPath(sessionRoot);
  const sep = win ? '\\' : '/';
  const root = trimSlash(win ? windowsForm(sessionRoot) : sessionRoot, sep);
  const file = win ? windowsForm(filePath) : filePath;
  const markers = [...ROOT_MARKERS[serverId], '.git'];
  let dir = parentOf(trimSlash(file, sep), sep);
  while (dir !== null && isInside(dir, root)) {
    let entries: string[] = [];
    try {
      entries = await io.readdir(dir);
    } catch {
      // Unreadable folder: keep walking up.
    }
    if (hasMarker(entries, markers)) return dir;
    if (dir === root) break;
    dir = parentOf(dir, sep);
  }
  return root;
}

export function fileUri(path: string): string {
  const p = path.replace(/\\/g, '/');
  const win = /^[A-Za-z]:/.test(p);
  const segs = p
    .split('/')
    .map((s, i) => (win && i === 0 ? s : encodeURIComponent(s)));
  const joined = segs.join('/');
  return `file://${win ? '/' : ''}${joined}`;
}

export function uriToPath(uri: string): string {
  let rest = uri.replace(/^file:\/\//i, '');
  rest = rest.slice(rest.includes('/') ? rest.indexOf('/') : rest.length);
  let path = rest;
  try {
    path = decodeURIComponent(rest);
  } catch {
    // Malformed escapes: keep the raw text.
  }
  if (/^\/[A-Za-z]:/.test(path)) return path.slice(1).replace(/\//g, '\\');
  return path;
}

/**
 * A jump target that opens read-only (spec ruling 9): outside the session folder, or
 * a dependency's own code under node_modules.
 */
export function opensReadOnly(path: string, sessionRoot: string): boolean {
  return !isInside(path, sessionRoot) || /[\\/]node_modules[\\/]/.test(path);
}
