// Text for paid asset spend: the header badge, the usage popover and the "generated" tag.
import { normalize, resolveInCwd } from '../../../shared/harness/paths';
import type {
  AssetSpendEntry,
  AssetSpendView,
} from '../../../shared/harness/types';
import { ASSET_NOUN, formatUsd } from '../assetTools/prices';

const fileName = (p: string): string => p.slice(p.lastIndexOf('/') + 1);
const capitalise = (s: string): string =>
  s.charAt(0).toUpperCase() + s.slice(1);

/** "Assets $2.40 of $5" | "Assets $2.40, no cap"; null while nothing is spent and no limit is set. */
export function assetBadgeLine(a: AssetSpendView | undefined): string | null {
  if (a === undefined) return null;
  const spent = formatUsd(a.spentUsd);
  if (a.cap.kind === 'usd') return `Assets ${spent} of ${formatUsd(a.cap.usd)}`;
  if (a.spentUsd <= 0) return null;
  if (a.cap.kind === 'unlimited') return `Assets ${spent}, no cap`;
  return `Assets ${spent}`;
}

/** The limit and the settled spend (calls still running are not counted until they finish). */
export function assetSummaryRows(
  a: AssetSpendView,
): { label: string; value: string }[] {
  const limit =
    a.cap.kind === 'usd'
      ? formatUsd(a.cap.usd)
      : a.cap.kind === 'unlimited'
        ? 'No cap'
        : a.cap.kind === 'off'
          ? 'Off'
          : 'Not set';
  return [
    { label: 'Limit', value: limit },
    { label: 'Spent', value: formatUsd(a.spentUsd) },
  ];
}

function entryValue(e: AssetSpendEntry): string {
  const usd = formatUsd(e.costUsd);
  if (!e.ok) return `failed, ${usd}`;
  return e.estimated ? `about ${usd}` : usd;
}

/** One row per paid call, newest first; a row with a path opens that file. */
export function assetDetailRows(
  a: AssetSpendView,
): { label: string; value: string; path?: string }[] {
  return a.entries.map((e) => ({
    label:
      e.path !== undefined
        ? `${capitalise(ASSET_NOUN[e.kind])} · ${fileName(e.path)}`
        : capitalise(ASSET_NOUN[e.kind]),
    value: entryValue(e),
    ...(e.path !== undefined ? { path: e.path } : {}),
  }));
}

/** Paths (as the tools reported them) of files this session generated. */
export function generatedPaths(a: AssetSpendView | undefined): Set<string> {
  const s = new Set<string>(a?.generated ?? []);
  for (const e of a?.entries ?? [])
    if (e.ok && e.path !== undefined) s.add(e.path);
  return s;
}

/** "Generating 3D model, 40%" for the first call still running. */
export function runningLine(a: AssetSpendView | undefined): string | null {
  const j = a?.running[0];
  if (j === undefined) return null;
  const base = `Generating ${ASSET_NOUN[j.kind]}`;
  return j.progress !== undefined
    ? `${base}, ${String(Math.round(j.progress * 100))}%`
    : base;
}

/** One spelling per file: normalised, and macOS's /private/{tmp,var,etc} folded to /{tmp,var,etc}. */
function canonicalPath(p: string): string {
  const n = normalize(p);
  return /^\/private\/(tmp|var|etc)(\/|$)/.test(n)
    ? n.slice('/private'.length)
    : n;
}

/**
 * The files the session generated, as comparable absolute paths. The tools write relative to
 * the session cwd and may report either a relative or an absolute path.
 */
export function generatedAbsolutePaths(
  a: AssetSpendView | undefined,
  cwd: string,
): Set<string> {
  const out = new Set<string>();
  for (const p of generatedPaths(a))
    out.add(canonicalPath(resolveInCwd(p, cwd)));
  return out;
}

/** Whether the rail's path (absolute, rooted at the repo or the cwd) is one of the generated files. */
export function isGeneratedPath(
  generated: ReadonlySet<string>,
  assetPath: string,
): boolean {
  return generated.has(canonicalPath(assetPath));
}
