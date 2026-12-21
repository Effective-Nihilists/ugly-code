// The harness's one set of path helpers. Pure string logic (no node:path), so the page,
// the task bundles and the tests share it. POSIX rules, except where a Windows path is
// named: only there is a backslash a separator (on POSIX it is part of a file name).

/** POSIX absolute, or a Windows drive path (C:\ or C:/). */
export function isAbsolutePath(p: string): boolean {
  return p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p);
}

/** Collapse `.`, `..` and repeated slashes in a POSIX path. */
export function normalize(p: string): string {
  const abs = p.startsWith('/');
  const out: string[] = [];
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') out.pop();
      else if (!abs) out.push('..');
    } else out.push(seg);
  }
  return (abs ? '/' : '') + out.join('/');
}

/** A Windows folder: on a drive (`C:\`, `C:/`) or a share (`\\server\share`). */
export function isWindowsPath(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\');
}

/**
 * One spelling of an absolute Windows path: forward slashes, a small drive letter, no
 * `.` or `..`. Null for anything else, device paths (`\\?\`) included, and for names of
 * only dots and spaces, which Windows reads in ways of its own (`.. ` climbs). The case
 * of names is kept: a folder can be case-sensitive, and a miss only refuses.
 */
function windowsKey(p: string): string | null {
  const s = p.replace(/\\/g, '/');
  const drive = /^([A-Za-z]:)\//.exec(s);
  const share = /^\/\/([^/]*[^/ .?][^/]*)\/([^/]*[^/ .][^/]*)(?=\/|$)/.exec(s);
  const head = drive?.[1]?.toLowerCase() ?? share?.[0];
  if (head === undefined) return null;
  const out: string[] = [];
  for (const seg of s.slice(head.length).split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') out.pop();
    else if (/^[ .]+$/.test(seg)) return null;
    else out.push(seg);
  }
  return [head, ...out].join('/');
}

/** Whether two absolute paths name the same file, however they are spelled. */
export function samePath(a: string, b: string): boolean {
  return pathKey(a) === pathKey(b);
}

/** A path as a map key: equal for every spelling of it. */
export function pathKey(p: string): string {
  return (isWindowsPath(p) ? windowsKey(p) : null) ?? normalize(p);
}

export function isInside(path: string, cwd: string): boolean {
  if (isWindowsPath(cwd)) {
    const root = windowsKey(cwd);
    const p = windowsKey(path);
    return (
      root !== null && p !== null && (p === root || p.startsWith(`${root}/`))
    );
  }
  const root = normalize(cwd);
  const p = normalize(path);
  if (p === root) return true;
  const prefix = root.endsWith('/') ? root : `${root}/`;
  return p.startsWith(prefix);
}

/** Absolute form of `path` (relative ones are taken from `cwd`). Windows paths and an empty cwd pass through. */
export function resolveInCwd(path: string, cwd: string): string {
  if (path.startsWith('/')) return normalize(path);
  if (isAbsolutePath(path) || cwd === '') return path;
  return normalize(`${cwd}/${path}`);
}

/** The last folder name of a project path. */
export function repoName(cwd: string): string {
  return cwd.split('/').filter(Boolean).pop() ?? cwd;
}
