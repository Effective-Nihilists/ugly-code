// Fork records: ~/.ugly-code/forks.json ({ v: 1, forks: [...] }), read and
// written by the harness-index task only. Same rules as favorites.ts: atomic
// writes (temp + rename), a corrupt file is moved to forks.json.bak and reads
// as empty. Updates in this process run one at a time.
import { join } from 'node:path';
import { z } from 'zod';
import {
  ForkRecordSchema,
  type ForkRecord,
} from '../../../shared/harness/forks';
import type { FavoritesFs } from '../index/favorites';

export type ForkStoreFs = FavoritesFs;

const ForksFileSchema = z.object({
  v: z.literal(1),
  forks: z.array(ForkRecordSchema),
});

export function forksPath(home: string): string {
  return join(home, '.ugly-code', 'forks.json');
}

function isMissing(e: unknown): boolean {
  return (
    typeof e === 'object' && e !== null && 'code' in e && e.code === 'ENOENT'
  );
}

export async function readForks(
  fs: ForkStoreFs,
  home: string,
): Promise<ForkRecord[]> {
  const path = forksPath(home);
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
  const r = ForksFileSchema.safeParse(parsed);
  if (r.success) return r.data.forks;
  console.error(
    `harness-index: ${path} is not a forks file; moved it to forks.json.bak`,
  );
  try {
    await fs.rename(path, `${path}.bak`);
  } catch (e) {
    // Another reader moved it first.
    if (!isMissing(e)) throw e;
  }
  return [];
}

async function writeForks(
  fs: ForkStoreFs,
  home: string,
  forks: ForkRecord[],
): Promise<void> {
  const path = forksPath(home);
  await fs.mkdir(join(home, '.ugly-code'));
  const tmp = `${path}.${String(process.pid)}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify({ v: 1, forks }, null, 1)}\n`);
  await fs.rename(tmp, path);
}

let queue: Promise<unknown> = Promise.resolve();

/** Read, change and write the records; calls never interleave. Returns the new list. */
export function updateForks(
  fs: ForkStoreFs,
  home: string,
  change: (forks: ForkRecord[]) => ForkRecord[],
): Promise<ForkRecord[]> {
  const next = queue.then(async () => {
    const forks = change(await readForks(fs, home));
    await writeForks(fs, home, forks);
    return forks;
  });
  queue = next.catch(() => undefined);
  return next;
}
