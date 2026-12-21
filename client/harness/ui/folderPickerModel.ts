// Pure helpers for the New session folder picker.
import { normalize } from '../../../shared/harness/paths';
import { harnessLabel } from '../../../shared/harness/harnessRoute';
import type { HarnessKind } from '../../../shared/harness/types';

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

export interface HarnessPickCopy {
  /** While the popup looks for the CLI. */
  looking: string;
  /** When this computer has none yet. */
  missing: string;
  /** Under a chosen folder that is not a git repo. */
  notRepo: string;
}

/** The New session popup's copy for the agent picked in its Claude / Codex switch. */
export function harnessPickCopy(harness: HarnessKind): HarnessPickCopy {
  const cli = harness === 'codex' ? 'Codex' : 'Claude Code';
  const agent = harnessLabel(harness);
  return {
    looking: `Looking for ${cli}...`,
    missing: `${cli} is not installed yet. Starting the session installs it through Ugly Studio.`,
    notRepo: `Not a git repo. ${agent} can still work here, but changes won't be tracked.`,
  };
}
