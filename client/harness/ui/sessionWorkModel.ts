// What a session changed, as the Code list, the files rail and the Changes view show
// it. The list comes from the harness-index task (sessionWork); these are the pure parts.
import type { z } from 'zod';
import { isInside } from '../../../shared/harness/paths';
import type { SessionWorkReplySchema } from '../../../shared/harness/schemas';
import { assetKind, type Asset } from '../assets/sessionAssets';

export type SessionWorkInfo = z.infer<typeof SessionWorkReplySchema>;
/** undefined: still being looked up; null: it could not be read. */
export type WorkState = SessionWorkInfo | null | undefined;

/** The chat's files plus the rest of the session's work, each under where it is now. */
export function withSessionWork(
  assets: Asset[],
  work: WorkState,
  cwd: string,
): Asset[] {
  if (work == null) return assets;
  const moved = new Map(work.moved);
  const gone = new Set(work.absent);
  const byPath = new Map(work.files.map((f) => [f.path, f]));
  const out = new Map<string, Asset>();
  for (const a of assets) {
    const path = moved.get(a.path) ?? a.path;
    if (gone.has(path) || out.has(path)) continue;
    const change = byPath.get(path)?.change ?? a.change;
    out.set(path, {
      ...a,
      path,
      change,
      insideRepo: path === a.path ? a.insideRepo : isInside(path, cwd),
    });
  }
  for (const f of work.files)
    if (!out.has(f.path))
      out.set(f.path, {
        path: f.path,
        kind: assetKind(f.path),
        change: f.change,
        insideRepo: isInside(f.path, cwd),
        turn: 0,
      });
  return [...out.values()];
}

/** Changes whenever the work does, so a view knows to load again. */
export function workKey(work: WorkState): string {
  if (work == null) return '';
  return [
    ...work.files.map((f) => `${f.committed ? 'c' : 'u'}${f.path}`),
    ...work.absent,
  ].join('\n');
}

const files = (n: number): string => `${n} file${n === 1 ? '' : 's'}`;

function commandsNote(n: number): string {
  return `It ran ${n} command${n === 1 ? '' : 's'}, and a file changed only by a command can be missing here.`;
}

/** The Code list's text when it has no file to show. */
export function codeEmptyText(work: WorkState, cwd: string): string {
  const all = 'Switch to All files to read the project.';
  if (work === undefined) return 'Looking for what this session changed...';
  if (work === null) return `Could not read what this session changed. ${all}`;
  const outside = work.files.filter((f) => !isInside(f.path, cwd)).length;
  if (work.absentInside > 0)
    return `This session changed ${files(work.absentInside)} that ${work.absentInside === 1 ? 'is' : 'are'} not in this folder now. See Changes.`;
  if (outside > 0)
    return `This session changed ${files(outside)}, all outside this folder. ${all}`;
  if (work.commands > 0)
    return `No file changes found for this session. ${commandsNote(work.commands)} ${all}`;
  return `Nothing has changed yet. ${all}`;
}

/** The note under a Code list that cannot show everything; null when it does. */
export function codeListNote(work: WorkState): string | null {
  if (work == null) return null;
  const parts: string[] = [];
  if (work.filesOmitted > 0)
    parts.push(`${files(work.filesOmitted)} more not listed.`);
  if (work.absentInside > 0)
    parts.push(
      `${files(work.absentInside)} it changed ${work.absentInside === 1 ? 'is' : 'are'} not here now, such as deleted ones. See Changes.`,
    );
  return parts.length > 0 ? parts.join(' ') : null;
}

/** Changes' "This session" text when the diff is empty. */
export function changesEmptyText(
  work: WorkState,
  wrote: boolean,
  agent: string,
): string {
  if (work === null && !wrote)
    return 'Could not read what this session changed. All uncommitted still works.';
  if (wrote || (work != null && work.files.length + work.absent.length > 0))
    return 'No changes left to show for this session in this repo.';
  if (work != null && work.commands > 0)
    return `No file changes found for this session. ${commandsNote(work.commands)}`;
  return `${agent} has not changed any files yet.`;
}
