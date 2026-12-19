// Cached "is this a file" check for path-looking text. Positive results live for
// the page; negative ones expire at turn end (Claude may create the file later).
import { native } from 'ugly-app/native';

const cache = new Map<string, Promise<boolean>>();
const missing = new Set<string>();

export function fileExists(path: string): Promise<boolean> {
  let hit = cache.get(path);
  if (hit === undefined) {
    hit = native.fs.stat(path).then(
      (s) => s.isFile,
      () => false,
    );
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
