// Where a generated asset may be written. Same rules as Code view: textual containment
// first, then the real path (symlinks resolved) must sit inside the real cwd. An existing
// file is never replaced unless the agent asked to overwrite a file this session wrote.
import {
  isInside,
  normalize,
  resolveInCwd,
} from '../../../shared/harness/paths';
import { z } from 'zod';
import { resolveInside } from '../native/containment';

const EexistError = z.object({ code: z.literal('EEXIST') });

/** The error an O_EXCL ('new') write throws when the name is taken (a file, a folder or a link). */
export function isEexist(e: unknown): boolean {
  return EexistError.safeParse(e).success;
}

/** Where a bare filename goes: the first of these that exists, else <cwd>/assets. */
export const ASSET_DIRS = [
  'client/public/assets',
  'public/assets',
  'src/assets',
  'assets',
  'static',
];

const MAX_SUFFIX = 1000;

export async function defaultAssetDir(
  cwd: string,
  exists: (p: string) => Promise<boolean>,
): Promise<string> {
  const root = normalize(cwd);
  for (const d of ASSET_DIRS) {
    const p = `${root}/${d}`;
    if (await exists(p)) return p;
  }
  return `${root}/assets`;
}

export interface WriteTargetOptions {
  overwrite: boolean;
  wasWritten: (p: string) => boolean;
  /** lstat semantics: a link counts as existing even when it dangles, so a write never follows one. */
  exists: (p: string) => Promise<boolean>;
  realpath: (p: string) => Promise<string>;
  mkdirp: (p: string) => Promise<void>;
}

/** replace: the path is a file this session wrote and may be replaced; else it must be created new (O_EXCL). */
export type WriteTarget =
  { ok: true; path: string; replace: boolean } | { ok: false; message: string };

function dirname(p: string): string {
  const i = p.lastIndexOf('/');
  return i <= 0 ? '/' : p.slice(0, i);
}

function basename(p: string): string {
  return p.slice(p.lastIndexOf('/') + 1);
}

/** "x.png" + 2 -> "x-2.png"; "blob" + 2 -> "blob-2"; ".env" + 2 -> ".env-2". */
function withSuffix(name: string, n: number): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return `${name}-${String(n)}`;
  return `${name.slice(0, dot)}-${String(n)}${name.slice(dot)}`;
}

function refuse(message: string): WriteTarget {
  return { ok: false, message };
}

/**
 * The textual checks only (no I/O): the absolute path a request names, or a refusal.
 * Run before spending money, so a bad path never costs anything.
 */
export function checkRequestedPath(
  requested: string,
  cwd: string,
): { ok: true; abs: string; bare: boolean } | { ok: false; message: string } {
  const r = requested.trim();
  const notAFile = {
    ok: false as const,
    message: `Not written: "${requested}" is not a file name.`,
  };
  if (r === '' || r.endsWith('/')) return notAFile;
  const bare = !r.includes('/') && !r.includes('\\');
  if (bare && (r === '.' || r === '..')) return notAFile;
  const root = normalize(cwd);
  const abs = bare ? `${root}/${r}` : resolveInCwd(r, root);
  if (!abs.startsWith('/') || !isInside(abs, root) || abs === root)
    return {
      ok: false,
      message: `Not written: ${requested} is outside the project folder (${root}). Write inside it.`,
    };
  return { ok: true, abs, bare };
}

export async function resolveWriteTarget(
  requested: string,
  cwd: string,
  o: WriteTargetOptions,
): Promise<WriteTarget> {
  const checked = checkRequestedPath(requested, cwd);
  if (!checked.ok) return checked;
  const root = normalize(cwd);
  const outside = refuse(
    `Not written: ${requested} resolves outside the project folder (${root}), through a link. Write inside it.`,
  );
  const abs = checked.bare
    ? `${await defaultAssetDir(root, o.exists)}/${basename(checked.abs)}`
    : checked.abs;
  const parent = dirname(abs);

  // The nearest existing ancestor must really be inside, before any folder is made.
  let anc = parent;
  while (anc !== root && isInside(anc, root) && !(await o.exists(anc)))
    anc = dirname(anc);
  if ((await resolveInside(anc, root, o.realpath)) === null) return outside;
  try {
    await o.mkdirp(parent);
  } catch (e) {
    return refuse(
      `Not written: could not create the folder ${parent}: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  // And the parent again, now that it exists (a link may have been made meanwhile).
  const realParent = await resolveInside(parent, root, o.realpath);
  if (realParent === null) return outside;

  const name = basename(abs);
  for (let n = 1; n <= MAX_SUFFIX; n++) {
    const candidate = n === 1 ? abs : `${parent}/${withSuffix(name, n)}`;
    if (!(await o.exists(candidate)))
      return { ok: true, path: candidate, replace: false };
    // Replace only a file this session wrote, on request, and never through a link.
    if (
      o.overwrite &&
      o.wasWritten(candidate) &&
      (await resolveInside(candidate, root, o.realpath)) ===
        `${realParent}/${basename(candidate)}`
    )
      return { ok: true, path: candidate, replace: true };
  }
  return refuse(`Not written: too many files named like ${name} in ${parent}.`);
}
