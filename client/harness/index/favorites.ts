// Favorite sessions: a small local file of our own, ~/.ugly-code/favorites.json
// ({ v: 1, ids: [...] }), read and written by the harness-index task. IO is
// injected so tests run against a temp home. Writes are atomic (temp + rename);
// a corrupt file is moved to favorites.json.bak (never silently overwritten)
// and reads as an empty list.
import { join } from 'node:path';
import { FavoritesFileSchema } from '../../../shared/harness/schemas';

export interface FavoritesFs {
  readFile: (path: string) => Promise<string>;
  writeFile: (path: string, data: string) => Promise<void>;
  rename: (from: string, to: string) => Promise<void>;
  mkdir: (path: string) => Promise<void>;
}

export function favoritesPath(home: string): string {
  return join(home, '.ugly-code', 'favorites.json');
}

function isMissing(e: unknown): boolean {
  return (
    typeof e === 'object' && e !== null && 'code' in e && e.code === 'ENOENT'
  );
}

export async function readFavorites(
  fs: FavoritesFs,
  home: string,
): Promise<string[]> {
  const path = favoritesPath(home);
  let raw: string;
  try {
    raw = await fs.readFile(path);
  } catch (e) {
    if (isMissing(e)) return [];
    throw e;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  const r = FavoritesFileSchema.safeParse(parsed);
  if (r.success) return [...new Set(r.data.ids)];
  console.error(
    `harness-index: ${path} is not a favorites file; moved it to favorites.json.bak`,
  );
  await fs.rename(path, `${path}.bak`);
  return [];
}

async function writeFavorites(
  fs: FavoritesFs,
  home: string,
  ids: string[],
): Promise<void> {
  const path = favoritesPath(home);
  await fs.mkdir(join(home, '.ugly-code'));
  const tmp = `${path}.${String(process.pid)}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify({ v: 1, ids })}\n`);
  await fs.rename(tmp, path);
}

// One writer at a time: this computer's pages and its phones share the file.
let writes: Promise<unknown> = Promise.resolve();

/** Adds or removes one session; returns the new list (newest favorite first). */
export function setFavorite(
  fs: FavoritesFs,
  home: string,
  sessionId: string,
  favorite: boolean,
): Promise<string[]> {
  const run = writes.then(() => applyFavorite(fs, home, sessionId, favorite));
  writes = run.catch(() => undefined);
  return run;
}

async function applyFavorite(
  fs: FavoritesFs,
  home: string,
  sessionId: string,
  favorite: boolean,
): Promise<string[]> {
  const ids = await readFavorites(fs, home);
  const has = ids.includes(sessionId);
  if (has === favorite) return ids;
  const next = favorite
    ? [sessionId, ...ids]
    : ids.filter((x) => x !== sessionId);
  await writeFavorites(fs, home, next);
  return next;
}

/** Drops a deleted session from favorites; a no-op when it was not one. */
export async function forgetFavorite(
  fs: FavoritesFs,
  home: string,
  sessionId: string,
): Promise<void> {
  await setFavorite(fs, home, sessionId, false);
}
