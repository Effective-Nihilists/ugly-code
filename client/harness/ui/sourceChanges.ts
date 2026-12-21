import type { ChangesSource } from './sources';
import { parseUnifiedDiff, type DiffFile } from './diffModel';

export function filePatches(diff: string) {
  return diff.split(/^(?=diff --git )/m).flatMap((raw) => {
    const file = parseUnifiedDiff(raw).at(0);
    return file ? [{ file, raw }] : [];
  });
}
export type FilePatch = ReturnType<typeof filePatches>[number];

/** Keep coordinates in the destination file. A deletion occupies a boundary, not a line. */
export function sourceChanges(file?: DiffFile) {
  const added: number[] = [],
    removed: number[] = [],
    jumps: number[] = [];
  for (const h of file?.hunks ?? []) {
    const match = /\+(\d+)(?:,(\d+))?/.exec(h.header);
    let next = Number(match?.[1] ?? 1) + (match?.[2] === '0' ? 1 : 0);
    let changing = false;
    for (const l of h.lines) {
      if (l.kind !== 'ctx' && !changing) jumps.push(next);
      changing = l.kind !== 'ctx';
      if (l.kind === 'del') {
        if (removed.at(-1) !== next) removed.push(next);
      } else {
        if (l.kind === 'add') added.push(next);
        next++;
      }
    }
  }
  return { added, removed, jumps };
}

/** Another session can change the checkout while the commit dialog is open.
 * Recheck the selected patches, ignoring edits to unrelated paths. */
export function reviewedCommit(
  source: ChangesSource,
  checked: FilePatch[],
): ChangesSource {
  return {
    ...source,
    commit: async (cwd, paths, msg) => {
      try {
        const latest = await source.diff(cwd, { kind: 'uncommitted' });
        const byPath = new Map(
          filePatches(latest.diff ?? '').map((p) => [p.file.path, p.raw]),
        );
        if (
          latest.truncated ||
          checked.some((p) => byPath.get(p.file.path) !== p.raw)
        )
          return {
            ok: false,
            out: 'A selected file changed after review. Close this dialog, refresh and review the files again.',
          };
        return await source.commit(cwd, paths, msg);
      } catch (e) {
        return { ok: false, out: e instanceof Error ? e.message : String(e) };
      }
    },
  };
}
