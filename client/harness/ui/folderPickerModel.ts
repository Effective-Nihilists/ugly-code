// Pure helpers for the New session folder picker.
import { normalize } from '../../../shared/harness/paths';

export interface Crumb {
  label: string;
  path: string;
}

function inHome(path: string, home: string): boolean {
  return home !== '' && (path === home || path.startsWith(`${home}/`));
}

/** Breadcrumb segments: from ~ when inside home, else from /. */
export function crumbs(path: string, home: string): Crumb[] {
  const p = normalize(path) || '/';
  const base: Crumb = inHome(p, home)
    ? { label: '~', path: home }
    : { label: '/', path: '/' };
  const rest = p.slice(base.path.length).split('/').filter(Boolean);
  const out = [base];
  let acc = base.path === '/' ? '' : base.path;
  for (const seg of rest) {
    acc = `${acc}/${seg}`;
    out.push({ label: seg, path: acc });
  }
  return out;
}

export function tildify(path: string, home: string): string {
  if (!inHome(path, home)) return path;
  return path === home ? '~' : `~${path.slice(home.length)}`;
}

/** A typed or pasted path as an absolute folder: ~ expands, relative is taken from `current`. */
export function expandTyped(
  text: string,
  home: string,
  current: string,
): string | null {
  const t = text.trim();
  if (t === '') return null;
  if (t === '~') return home;
  if (t.startsWith('~/')) return normalize(`${home}/${t.slice(2)}`);
  if (t.startsWith('/')) return normalize(t) || '/';
  return normalize(`${current}/${t}`) || '/';
}

export function filterRepos<R extends { path: string; name: string }>(
  repos: R[],
  query: string,
  home: string,
): R[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return repos;
  return repos.filter((r) => {
    const hay = `${r.name} ${r.path} ${tildify(r.path, home)}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** The folder containing `path` ('/' for a top-level folder). */
export function parentPath(path: string): string {
  const i = path.lastIndexOf('/');
  return i <= 0 ? '/' : path.slice(0, i);
}
