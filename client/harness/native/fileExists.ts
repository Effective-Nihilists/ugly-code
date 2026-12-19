// Cached "is this a file" check for path-looking text. One stat per path for the
// life of the page.
import { native } from 'ugly-app/native';

const cache = new Map<string, Promise<boolean>>();

export function fileExists(path: string): Promise<boolean> {
  let hit = cache.get(path);
  if (hit === undefined) {
    hit = native.fs.stat(path).then(
      (s) => s.isFile,
      () => false,
    );
    cache.set(path, hit);
  }
  return hit;
}
