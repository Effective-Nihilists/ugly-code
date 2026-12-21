// Maps a line (or dragged range) picked in a Changes diff onto the working file, so an
// `@ai` comment can be inserted there. Pure. Planner's call 7: find the target by text,
// first at the diff's own line number, then the nearest exact match whose neighbours
// match the surrounding diff lines, then the nearest exact match.
import { normalize } from '../../../shared/harness/paths';
import type { AiScan } from '../../../shared/harness/aiCommentSchemas';
import type { DiffFile, DiffLine } from './diffModel';

/** Line indexes inside the hunk, inclusive. */
export interface DiffPick {
  file: DiffFile;
  hunk: number;
  from: number;
  to: number;
}

export type Anchor =
  | {
      kind: 'ok';
      beforeLine: number;
      expectLine: string;
      rangeLines: number;
      removedQuote?: string;
    }
  | { kind: 'gone' };

const bare = (s: string): string => (s.endsWith('\r') ? s.slice(0, -1) : s);

/** The surviving (non-deleted) line before or after index `i`, skipping removed lines. */
function surviving(
  lines: DiffLine[],
  i: number,
  dir: -1 | 1,
): DiffLine | undefined {
  for (let k = i + dir; k >= 0 && k < lines.length; k += dir)
    if (lines[k].kind !== 'del') return lines[k];
  return undefined;
}

/** 1-based working line for the surviving diff line at `ti`, or null. */
function locate(
  lines: DiffLine[],
  ti: number,
  working: string[],
): number | null {
  const t = lines[ti];
  const text = t.text;
  const nn = t.newNo ?? 1;
  const at = (n: number): string | undefined =>
    n >= 1 && n <= working.length ? bare(working[n - 1]) : undefined;
  if (at(nn) === text) return nn;
  const prev = surviving(lines, ti, -1);
  const next = surviving(lines, ti, 1);
  const nearest = (cands: number[]): number | null => {
    let best: number | null = null;
    for (const c of cands)
      if (
        best === null ||
        Math.abs(c - nn) < Math.abs(best - nn) ||
        (Math.abs(c - nn) === Math.abs(best - nn) && c < best)
      )
        best = c;
    return best;
  };
  const exact: number[] = [];
  for (let n = 1; n <= working.length; n++) if (at(n) === text) exact.push(n);
  const framed = exact.filter(
    (n) =>
      (prev === undefined || at(n - 1) === prev.text) &&
      (next === undefined || at(n + 1) === next.text),
  );
  return nearest(framed) ?? nearest(exact);
}

export function anchorInWorking(pick: DiffPick, working: string[]): Anchor {
  const lines = pick.file.hunks[pick.hunk]?.lines ?? [];
  const picked = lines.slice(pick.from, pick.to + 1);
  const keep = picked.filter((l) => l.kind !== 'del');
  const expectAt = (n: number): string =>
    n >= 1 && n <= working.length ? bare(working[n - 1]) : '';
  if (keep.length > 0) {
    const ti = lines.indexOf(keep[0]);
    const found = locate(lines, ti, working);
    if (found === null) return { kind: 'gone' };
    return {
      kind: 'ok',
      beforeLine: found,
      expectLine: expectAt(found),
      rangeLines: Math.max(1, keep.length),
    };
  }
  // Only removed lines: the gap is the place, above the next surviving line.
  if (picked.length === 0) return { kind: 'gone' };
  const removedQuote = picked[0].text.trim();
  let ti = -1;
  for (let k = pick.to + 1; k < lines.length; k++)
    if (lines[k].kind !== 'del') {
      ti = k;
      break;
    }
  if (ti >= 0) {
    const found = locate(lines, ti, working);
    if (found === null) return { kind: 'gone' };
    return {
      kind: 'ok',
      beforeLine: found,
      expectLine: expectAt(found),
      rangeLines: 1,
      removedQuote,
    };
  }
  for (let k = pick.from - 1; k >= 0; k--)
    if (lines[k].kind !== 'del') {
      ti = k;
      break;
    }
  if (ti < 0) return { kind: 'gone' };
  const found = locate(lines, ti, working);
  if (found === null) return { kind: 'gone' };
  return {
    kind: 'ok',
    beforeLine: found + 1,
    expectLine: expectAt(found + 1),
    rangeLines: 1,
    removedQuote,
  };
}

/** Open @ai comments in the files a commit would take (`paths` are repo-relative). */
export function aiCountFor(
  paths: string[],
  repoRoot: string,
  scan: AiScan | null,
): number {
  if (scan === null) return 0;
  const root = normalize(repoRoot);
  const wanted = new Set(paths.map((p) => normalize(`${root}/${p}`)));
  let n = 0;
  for (const c of scan.comments) if (wanted.has(normalize(c.absPath))) n++;
  return n;
}
