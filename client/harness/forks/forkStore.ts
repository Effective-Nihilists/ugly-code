// Fork records: ~/.ugly-code/forks.json ({ v: 1, forks: [...] }), written by the
// harness-index task only (a session's proxy reads them). Same rules as favorites.ts: atomic
// writes (temp + rename), a corrupt file is moved to forks.json.bak and reads
// as empty. A single bad record is left out and the rest are kept. Updates in this process run one at a time.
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
  forks: z.array(z.unknown()),
});

export function forksPath(home: string): string {
  return join(home, '.ugly-code', 'forks.json');
}

function isMissing(e: unknown): boolean {
  return (
    typeof e === 'object' && e !== null && 'code' in e && e.code === 'ENOENT'
  );
}

interface ForksFile {
  forks: ForkRecord[];
  /** Entries this version cannot read: left out of the list, written back as they are. */
  bad: unknown[];
}

const reported = new Set<string>();

async function readFile(
  fs: ForkStoreFs,
  home: string,
  repair: boolean,
): Promise<ForksFile> {
  const path = forksPath(home);
  let raw: string;
  try {
    raw = await fs.readFile(path);
  } catch (e) {
    if (isMissing(e)) return { forks: [], bad: [] };
    throw e;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  const r = ForksFileSchema.safeParse(parsed);
  if (r.success) {
    const out: ForksFile = { forks: [], bad: [] };
    for (const entry of r.data.forks) {
      const rec = ForkRecordSchema.safeParse(entry);
      if (rec.success) out.forks.push(rec.data);
      else {
        out.bad.push(entry);
        // The list is read every few seconds: say it once.
        const key = JSON.stringify(entry);
        if (!reported.has(key))
          console.error(
            `harness: ${path} has a fork record that cannot be read; left it out`,
            rec.error.message,
          );
        reported.add(key);
      }
    }
    return out;
  }
  if (!repair) {
    console.error(`harness: ${path} is not a forks file`);
    return { forks: [], bad: [] };
  }
  console.error(
    `harness-index: ${path} is not a forks file; moved it to forks.json.bak`,
  );
  try {
    await fs.rename(path, `${path}.bak`);
  } catch (e) {
    // Another reader moved it first.
    if (!isMissing(e)) throw e;
  }
  return { forks: [], bad: [] };
}

/** The records that can be read. `repair: false` (any task but the index) never touches the file. */
export async function readForks(
  fs: ForkStoreFs,
  home: string,
  o: { repair: boolean } = { repair: true },
): Promise<ForkRecord[]> {
  return (await readFile(fs, home, o.repair)).forks;
}

async function writeForks(
  fs: ForkStoreFs,
  home: string,
  forks: unknown[],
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
    const file = await readFile(fs, home, true);
    const forks = change(file.forks);
    await writeForks(fs, home, [...forks, ...file.bad]);
    return forks;
  });
  queue = next.catch(() => undefined);
  return next;
}
