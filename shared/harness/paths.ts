// The harness's one set of POSIX path helpers. Pure string logic (no node:path), so
// the page, the task bundles and the tests share it.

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

export function isInside(path: string, cwd: string): boolean {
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
