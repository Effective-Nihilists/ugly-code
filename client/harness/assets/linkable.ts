// Which path-looking spans of assistant prose may become links: inside the session
// cwd only (never /etc/passwd, ../x.ts, ~/...), and only after `exists` confirms.
import { findPaths, type PathMatch } from './pathMatch';
import { isInside, normalize } from './sessionAssets';

export function resolveInCwd(path: string, cwd: string): string {
  return path.startsWith('/') ? normalize(path) : normalize(`${cwd}/${path}`);
}

export function candidateMatches(text: string, cwd: string): PathMatch[] {
  return findPaths(text).filter((m) => isInside(resolveInCwd(m.path, cwd), cwd));
}

/** Matches whose absolute path exists. `exists` is never called for outside-cwd paths. */
export async function confirmedMatches(
  text: string,
  cwd: string,
  exists: (abs: string) => Promise<boolean>,
): Promise<{ match: PathMatch; abs: string }[]> {
  const out: { match: PathMatch; abs: string }[] = [];
  for (const match of candidateMatches(text, cwd)) {
    const abs = resolveInCwd(match.path, cwd);
    if (await exists(abs)) out.push({ match, abs });
  }
  return out;
}
