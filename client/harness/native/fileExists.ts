// Cached "is this a file" check for path-looking text. Positive results live for
// the page; negative ones expire at turn end (Claude may create the file later).
import { isNativeAvailable, native } from 'ugly-app/native';

const cache = new Map<string, Promise<boolean>>();
const missing = new Set<string>();

export function fileExists(path: string): Promise<boolean> {
  // The phone has no filesystem of the session's computer: plain text, no links.
  if (!isNativeAvailable()) return Promise.resolve(false);
  let hit = cache.get(path);
  if (hit === undefined) {
    // Most paths inferred from prose are guesses. The native exists call
    // returns false on a miss, avoiding an Electron IPC exception per guess.
    hit = native.fs
      .exists(path)
      .then(async (exists) => exists && (await native.fs.stat(path)).isFile)
      .catch(() => false);
    cache.set(path, hit);
    void hit.then((ok) => {
      if (!ok) missing.add(path);
    });
  }
  return hit;
}

/** Forget negative results (call when a turn ends). */
export function expireMissing(): void {
  for (const p of missing) cache.delete(p);
  missing.clear();
}
