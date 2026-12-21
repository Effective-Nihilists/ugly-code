// Pure rules for the compare page (forks Task 5): when Keep may run, the stats line,
// which changed files get a preview, the Keep copy, and the folder a kept session
// reopens in. Design: docs/superpowers/specs/2026-12-20-harness-ui-forks-design.md
// (rulings 10 to 13).
import {
  KEEP_SETTLED,
  KEEP_WAIT_ORIGINAL,
  type ForkFile,
  type ForkRecord,
  type ForkSide,
} from '../../../shared/harness/forks';
import { assetKind, type AssetKind } from '../assets/sessionAssets';
import type { LiveStatus } from './homeModel';

export type SideLabel = 'A' | 'B';

export const WAIT_TEXT = 'Wait for both to finish';
export const SETTLED_TEXT = KEEP_SETTLED;
export const MAX_PREVIEWS = 12;

/** Working, waiting on you, or running sub-agents: its files may still change. */
export function isBusy(l: LiveStatus | undefined): boolean {
  if (l === undefined) return false;
  return (
    l.state === 'running' ||
    l.state === 'needs_you' ||
    l.pending > 0 ||
    (l.agents ?? 0) > 0
  );
}

/**
 * Why Keep is off right now, or null when it may run (ruling 10). `root`: the
 * family's first session, which works in the folder Keep writes to.
 */
export function keepBlockedReason(
  a: LiveStatus | undefined,
  b: LiveStatus | undefined,
  root?: LiveStatus,
): string | null {
  if (isBusy(a) || isBusy(b)) return WAIT_TEXT;
  return isBusy(root) ? KEEP_WAIT_ORIGINAL : null;
}

/** A side whose Keep already ran shows its main-folder files: Keep again makes no sense. */
export function settled(side: ForkSide): boolean {
  return side.status === 'kept' || side.status === 'discarded';
}

/** The session ids Keep must refuse (sent to forkKeep as `live`). */
export function busyIds(live: LiveStatus[]): string[] {
  return live.filter(isBusy).map((l) => l.sessionId);
}

const plural = (n: number, one: string): string =>
  `${n} ${one}${n === 1 ? '' : 's'}`;

/** "4 files, +120 -8 since the fork point". */
export function statsLine(side: ForkSide): string {
  // A phone reply may list only the first files; the count is the real one.
  const n = side.fileCount ?? side.files.length;
  if (n === 0) return 'No changes since the fork point';
  return `${plural(n, 'file')}, +${side.added} -${side.removed} since the fork point`;
}

const PREVIEW_ORDER: readonly AssetKind[] = [
  'image',
  'video',
  'markdown',
  'html',
  'pdf',
];

/** Changed files worth a preview tile: images, video, markdown, HTML, PDF, in that order, at most 12. */
export function previewable(files: ForkSide['files']): ForkSide['files'] {
  const rank = (f: ForkFile): number =>
    f.kind === 'deleted' ? -1 : PREVIEW_ORDER.indexOf(assetKind(f.path));
  return files
    .map((f, i) => ({ f, i, r: rank(f) }))
    .filter((x) => x.r >= 0)
    .sort((x, y) => x.r - y.r || x.i - y.i)
    .slice(0, MAX_PREVIEWS)
    .map((x) => x.f);
}

/** The files not shown as previews, in their original order. */
export function restFiles(
  files: ForkSide['files'],
  previews: ForkSide['files'],
): ForkSide['files'] {
  const shown = new Set(previews.map((f) => f.path));
  return files.filter((f) => !shown.has(f.path));
}

/** How many paths Keep writes or deletes: every path either side changed (ruling 10). */
export function keepCount(a: ForkSide, b: ForkSide): number {
  return new Set([...a.files, ...b.files].map((f) => f.path)).size;
}

export const other = (l: SideLabel): SideLabel => (l === 'A' ? 'B' : 'A');

export function keepTitle(l: SideLabel): string {
  return `Keep ${l}?`;
}

/** What each side's folder has that git ignores: gone with the folder after Keep. */
function ignoredText(keep: ForkSide, otherSide: ForkSide): string {
  const sides = [keep, otherSide].filter((s) => s.status === 'active');
  const paths = [...new Set(sides.flatMap((s) => s.ignored ?? []))];
  if (paths.length === 0) return '';
  const more = sides.reduce(
    (n, s) => n + (s.ignoredCount ?? 0) - (s.ignored?.length ?? 0),
    0,
  );
  return ` Files git ignores are not copied and are deleted with the fork's folder: ${paths.join(', ')}${more > 0 ? ` and ${more} more` : ''}.`;
}

/**
 * The confirm body: what the main folder gets, and what becomes of the other side.
 * `saves` false: an older computer, which removes a fork without saving its files.
 */
export function keepBody(o: {
  label: SideLabel;
  count: number;
  /** How many of `count` are deleted there; absent from an older computer. */
  deletes?: number;
  keep: ForkSide;
  other: ForkSide;
  saves: boolean;
}): string {
  const l = o.label;
  const ol = other(l);
  const deletes = o.deletes ?? 0;
  const writes = o.count - deletes;
  const gone = plural(deletes, 'file');
  const gets =
    writes === 0 && deletes > 0
      ? `Keep deletes ${gone} from the main folder.`
      : `The main folder gets ${l}'s version of ${plural(writes, 'file')}${deletes > 0 ? ` and deletes ${gone} there` : ''}.`;
  if (!o.saves)
    return `${gets} ${o.other.status === 'source' ? `${ol}'s changes are replaced.` : `${ol}'s folder is removed.`} You can restore from Undo history.`;
  const main =
    o.keep.status === 'source' ? 'The main folder stays as it is.' : gets;
  const then =
    o.other.status === 'source'
      ? `What it had before is saved in ${l}'s session menu.`
      : `${ol}'s folder is removed; its files are saved in ${ol}'s session menu.`;
  return `${main} ${then}${ignoredText(o.keep, o.other)}`;
}

/** What Keep did not do: paths it left alone, and fork folders it did not remove. */
export interface KeepLeft {
  paths: string[];
  /** Counts the paths a phone reply had to leave out too. */
  total: number;
  folders: string[];
}

/** The result line when Keep left something: files not written, folders not removed. */
export function keptText({ paths, total, folders }: KeepLeft): string {
  const more = total - paths.length;
  const files =
    total > 0
      ? ` ${plural(total, 'file')} ${total === 1 ? 'was' : 'were'} left alone: ${paths.join(', ')}${more > 0 ? ` and ${more} more` : ''}`
      : '';
  const left =
    folders.length > 0
      ? ` ${folders.length === 1 ? 'This folder was' : 'These folders were'} not removed, because some files there are saved nowhere else: ${folders.join(', ')}`
      : '';
  return `Kept.${files}${files !== '' && left !== '' ? '.' : ''}${left}`;
}

/** Where a fork's cwd sits in the main checkout: the same place relative to the repo. */
export function mainFolderOf(r: ForkRecord): string {
  const wt = r.worktree.replace(/\/+$/, '');
  if (r.cwd === wt) return r.repoRoot;
  if (r.cwd.startsWith(`${wt}/`))
    return `${r.repoRoot.replace(/\/+$/, '')}${r.cwd.slice(wt.length)}`;
  return r.repoRoot;
}

/**
 * The folder the kept session reopens in after Keep (its worktree is gone): its own
 * folder when it is the source, the source's folder when the other side is, else the
 * kept fork's place in the main checkout.
 */
export function keptFolder(
  keep: ForkSide,
  otherSide: ForkSide,
  records: ForkRecord[],
): string {
  if (keep.status === 'source') return keep.cwd;
  if (otherSide.status === 'source') return otherSide.cwd;
  // Never the kept side's own cwd: that worktree is gone.
  const rec =
    records.find((r) => r.forkId === keep.sessionId) ??
    records.find((r) => r.forkId === otherSide.sessionId);
  return rec !== undefined ? mainFolderOf(rec) : otherSide.cwd;
}

export type SideMark = 'needs_you' | 'working' | 'idle' | 'kept' | 'discarded';

export function sideMark(
  side: ForkSide,
  live: LiveStatus | undefined,
): SideMark {
  if (side.status === 'kept') return 'kept';
  if (side.status === 'discarded') return 'discarded';
  if (live !== undefined && (live.pending > 0 || live.state === 'needs_you'))
    return 'needs_you';
  if (isBusy(live)) return 'working';
  return 'idle';
}

export const MARK_TEXT: Record<SideMark, string> = {
  needs_you: 'Needs you',
  working: 'Working',
  idle: 'Idle',
  kept: 'Kept',
  discarded: 'Discarded',
};

/** The folder a side opens in when the link lacks one: its record, else the family root's. */
export function cwdFor(id: string, records: ForkRecord[]): string | null {
  const own = records.find((r) => r.forkId === id);
  if (own !== undefined)
    return own.status === 'active' ? own.cwd : mainFolderOf(own);
  const child = records.find((r) => r.sourceSessionId === id);
  return child?.sourceCwd ?? null;
}
