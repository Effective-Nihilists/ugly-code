// Pure rules for the compare page (forks Task 5): when Keep may run, the stats line,
// which changed files get a preview, the Keep copy, and the folder a kept session
// reopens in. Design: docs/superpowers/specs/2026-12-20-harness-ui-forks-design.md
// (rulings 10 to 13).
import {
  KEEP_SETTLED,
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

/** Why Keep is off right now, or null when it may run (ruling 10). */
export function keepBlockedReason(
  a: LiveStatus | undefined,
  b: LiveStatus | undefined,
): string | null {
  return isBusy(a) || isBusy(b) ? WAIT_TEXT : null;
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

/** The confirm body; when the other side is the source, its changes are replaced, not removed. */
export function keepBody(
  l: SideLabel,
  n: number,
  otherIsSource: boolean,
): string {
  const o = other(l);
  const then = otherIsSource
    ? `${o}'s changes are replaced.`
    : `${o}'s worktree is removed.`;
  return `The main folder gets ${l}'s version of ${plural(n, 'file')}. ${then} You can restore from Undo history.`;
}

/** The result line when Keep left paths alone; `total` counts paths that are not listed. */
export function skippedText(paths: string[], total = paths.length): string {
  const more = total - paths.length;
  return `Kept. ${plural(total, 'file')} ${total === 1 ? 'was' : 'were'} left alone: ${paths.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/** Where a fork's cwd sits in the main checkout: the same place relative to the repo. */
export function mainFolderOf(r: ForkRecord): string {
  const wt = r.worktree.replace(/\/+$/, '');
  if (r.cwd === wt) return r.repoRoot;
  if (r.cwd.startsWith(`${wt}/`))
    return `${r.repoRoot.replace(/\/+$/, '')}${r.cwd.slice(wt.length)}`;
  return r.sourceCwd;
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
