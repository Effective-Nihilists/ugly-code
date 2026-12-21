/**
 * Keep's writes to the main folder, all or nothing. Every new file is first written
 * to a staging folder inside it (where a full disk or an unreadable file shows), then
 * renamed into place, and what it replaces is moved aside, not deleted. A failure
 * moves everything back: that needs no disk space and gives back the same files.
 */
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  unlinkSync,
  type Stats,
} from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { SkippedPath } from '../../../shared/harness/types';
import {
  checkoutTo,
  parentBlocker,
  planApply,
  treeEntries,
  unsavedPaths,
} from './turnSnapshots';

/** Byte for byte, read in pieces: these files can be large. */
export function sameContent(a: string, b: string): boolean {
  if (statSync(a).size !== statSync(b).size) return false;
  const fa = openSync(a, 'r');
  try {
    const fb = openSync(b, 'r');
    try {
      const ba = Buffer.alloc(1024 * 1024);
      const bb = Buffer.alloc(1024 * 1024);
      for (;;) {
        const n = readSync(fa, ba);
        if (readSync(fb, bb) !== n) return false;
        if (n === 0) return true;
        if (ba.compare(bb, 0, n, 0, n) !== 0) return false;
      }
    } finally {
      closeSync(fb);
    }
  } finally {
    closeSync(fa);
  }
}

/** Keep failed after it began to write, and these paths could not be put back. */
export class NotPutBackError extends Error {
  constructor(
    cause: unknown,
    readonly paths: string[],
    /** Holds the main folder's own files that were moved aside. */
    readonly aside: string,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
  }
}

function statOrNull(p: string): Stats | null {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
}

function code(e: unknown): string {
  return e instanceof Error && 'code' in e ? String(e.code) : '';
}

/** One change made to the folder; `undo` throws when it cannot be taken back. */
interface Step {
  rel: string;
  undo: () => void;
}

/** The changes, each recorded as soon as it is made. */
class Journal {
  private readonly steps: Step[] = [];
  private aside = 0;
  constructor(
    private readonly top: string,
    private readonly old: string,
  ) {}

  /** Move the folder's own file at `rel` out of the way. */
  moveAside(rel: string): void {
    const from = join(this.top, rel);
    const to = join(this.old, String(this.aside++));
    renameSync(from, to);
    this.steps.push({
      rel,
      undo: () => {
        if (statOrNull(from) !== null) throw new Error(`${rel} is in the way`);
        renameSync(to, from);
      },
    });
  }

  /** Move a staged file to `rel`, where nothing is. */
  put(staged: string, rel: string): void {
    const dest = join(this.top, rel);
    this.makeParents(rel);
    renameSync(staged, dest);
    const put = lstatSync(dest);
    this.steps.push({
      rel,
      undo: () => {
        const now = statOrNull(dest);
        if (now === null) return;
        // Someone else wrote it since: that version is saved nowhere.
        if (
          now.ino !== put.ino ||
          now.size !== put.size ||
          now.mtimeMs !== put.mtimeMs
        )
          throw new Error(`${rel} changed`);
        unlinkSync(dest);
      },
    });
  }

  removeEmpty(rel: string): void {
    const dir = join(this.top, rel);
    const mode = lstatSync(dir).mode;
    rmdirSync(dir);
    this.steps.push({
      rel,
      undo: () => {
        if (statOrNull(dir)?.isDirectory() !== true) mkdirSync(dir, { mode });
      },
    });
  }

  /** Remove the folders that `rel` leaving has emptied. */
  prune(rel: string): void {
    for (let d = dirname(rel); d !== '.'; d = dirname(d)) {
      if (readdirSync(join(this.top, d)).length > 0) return;
      this.removeEmpty(d);
    }
  }

  private makeParents(rel: string): void {
    const missing: string[] = [];
    for (let d = dirname(rel); d !== '.'; d = dirname(d)) {
      if (statOrNull(join(this.top, d)) !== null) break;
      missing.unshift(d);
    }
    for (const d of missing) {
      const dir = join(this.top, d);
      mkdirSync(dir);
      this.steps.push({
        rel: d,
        undo: () => {
          try {
            rmdirSync(dir);
          } catch (e) {
            // Someone else's file is in it now: it stays.
            if (code(e) !== 'ENOTEMPTY' && code(e) !== 'ENOENT') throw e;
          }
        },
      });
    }
  }

  /** Take every change back, newest first; the paths where that failed. */
  rollBack(): string[] {
    const failed = new Set<string>();
    for (const s of this.steps.reverse()) {
      try {
        s.undo();
      } catch (e) {
        console.error(`harness-index: putting ${s.rel} back failed`, e);
        failed.add(s.rel);
      }
    }
    return [...failed].sort();
  }
}

/**
 * Make each of `paths` in `top` match the tree `source`, and copy `loose` (files no
 * snapshot holds) from the folder `from`. A file of `top` that `saved`, the recovery
 * point just recorded, does not hold is never replaced: it is reported skipped. On
 * any failure everything is put back, then it throws: NotPutBackError if some could not be.
 */
export async function applyKept(o: {
  top: string;
  source: string;
  paths: string[];
  from: string;
  loose: string[];
  saved: string;
}): Promise<{ written: string[]; deleted: string[]; skipped: SkippedPath[] }> {
  const { top } = o;
  const written: string[] = [];
  const skipped: SkippedPath[] = [];
  const src = await treeEntries(top, o.source);
  const loose = new Set<string>();
  for (const rel of o.loose) {
    if (!lstatSync(join(o.from, rel)).isFile()) {
      skipped.push({ path: rel, reason: 'symlink-in-path' });
      continue;
    }
    if (
      parentBlocker(top, rel, new Set<string>()) === null &&
      statOrNull(join(top, rel))?.isFile() === true &&
      sameContent(join(o.from, rel), join(top, rel))
    ) {
      written.push(rel);
      continue;
    }
    loose.add(rel);
    src.set(rel, 'loose');
  }
  const plan = planApply(top, src, [...o.paths, ...loose]);
  const unsaved = await unsavedPaths(top, o.saved, [
    ...plan.restore,
    ...plan.remove,
  ]);
  skipped.push(...plan.skipped);
  for (const path of unsaved) skipped.push({ path, reason: 'file-in-the-way' });
  const restore = plan.restore.filter((p) => !unsaved.has(p));
  const remove = plan.remove.filter((p) => !unsaved.has(p));

  const stage = join(top, `.ugly-code-${randomBytes(6).toString('hex')}`);
  const fresh = join(stage, 'new');
  const old = join(stage, 'old');
  // Removed at the end; only the new files when some old ones could not go back.
  const done = { remove: stage };
  try {
    mkdirSync(fresh, { recursive: true });
    mkdirSync(old);
    await checkoutTo(
      top,
      o.source,
      restore.filter((p) => !loose.has(p)),
      fresh,
    );
    for (const rel of restore) {
      if (!loose.has(rel)) continue;
      const own = join(o.from, rel);
      const copy = join(fresh, rel);
      const size = lstatSync(own).size;
      mkdirSync(dirname(copy), { recursive: true });
      await copyFile(own, copy, constants.COPYFILE_FICLONE);
      if (lstatSync(copy).size !== size)
        throw new Error(`${rel} changed while it was copied`);
    }

    // From here nothing waits, so no other work of this process runs in between.
    const journal = new Journal(top, old);
    try {
      for (const rel of remove) {
        journal.moveAside(rel);
        journal.prune(rel);
      }
      for (const rel of restore) {
        // Asked again: only folders the removals emptied may give way to a file.
        const blocker = parentBlocker(top, rel, new Set<string>());
        if (blocker !== null) {
          skipped.push({ path: rel, reason: blocker });
          continue;
        }
        const there = statOrNull(join(top, rel));
        if (there?.isDirectory() === true) {
          if (readdirSync(join(top, rel)).length > 0) {
            skipped.push({ path: rel, reason: 'directory-in-the-way' });
            continue;
          }
          journal.removeEmpty(rel);
        } else if (there !== null) journal.moveAside(rel);
        journal.put(join(fresh, rel), rel);
        written.push(rel);
      }
    } catch (e) {
      const left = journal.rollBack();
      if (left.length === 0) throw e;
      done.remove = fresh;
      throw new NotPutBackError(e, left, old);
    }
    return { written, deleted: remove, skipped };
  } finally {
    try {
      rmSync(done.remove, { recursive: true, force: true });
    } catch (e) {
      console.error(`harness-index: removing ${stage} failed`, e);
    }
  }
}
