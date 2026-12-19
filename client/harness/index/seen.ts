// When each session was last looked at: ~/.ugly-code/seen.json
// ({ v: 1, since, seen: { [sessionId]: ms } }), read and written by the
// harness-index task. `since` is fixed when the file is first made, so sessions
// that finished before tracking began do not all read as new. Same IO pattern as
// favorites: injected fs, atomic writes, a corrupt file moved to seen.json.bak.
import { join } from 'node:path';
import { SeenFileSchema } from '../../../shared/harness/schemas';

export interface SeenFs {
  readFile: (path: string) => Promise<string>;
  writeFile: (path: string, data: string) => Promise<void>;
  rename: (from: string, to: string) => Promise<void>;
  mkdir: (path: string) => Promise<void>;
}

export interface SeenState {
  since: number;
  seen: Record<string, number>;
}

export function seenPath(home: string): string {
  return join(home, '.ugly-code', 'seen.json');
}

function isMissing(e: unknown): boolean {
  return (
    typeof e === 'object' && e !== null && 'code' in e && e.code === 'ENOENT'
  );
}

async function writeSeen(
  fs: SeenFs,
  home: string,
  s: SeenState,
): Promise<void> {
  const path = seenPath(home);
  await fs.mkdir(join(home, '.ugly-code'));
  const tmp = `${path}.${String(process.pid)}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(
    tmp,
    `${JSON.stringify({ v: 1, since: s.since, seen: s.seen })}\n`,
  );
  await fs.rename(tmp, path);
}

/** The stored state; a missing (or corrupt) file starts tracking at `now`. */
export async function readSeen(
  fs: SeenFs,
  home: string,
  now: number,
): Promise<SeenState> {
  const path = seenPath(home);
  let raw: string | null = null;
  try {
    raw = await fs.readFile(path);
  } catch (e) {
    if (!isMissing(e)) throw e;
  }
  if (raw !== null) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }
    const r = SeenFileSchema.safeParse(parsed);
    if (r.success) return { since: r.data.since, seen: r.data.seen };
    console.error(
      `harness-index: ${path} is not a seen file; moved it to seen.json.bak`,
    );
    await fs.rename(path, `${path}.bak`);
  }
  const fresh: SeenState = { since: now, seen: {} };
  await writeSeen(fs, home, fresh);
  return fresh;
}

/** Records that a session was looked at `at`; a time older than the stored one is ignored. */
export async function markSeen(
  fs: SeenFs,
  home: string,
  sessionId: string,
  at: number,
  now: number,
): Promise<SeenState> {
  const s = await readSeen(fs, home, now);
  if ((s.seen[sessionId] ?? -Infinity) >= at) return s;
  const next: SeenState = {
    since: s.since,
    seen: { ...s.seen, [sessionId]: at },
  };
  await writeSeen(fs, home, next);
  return next;
}
