// Names the user gave sessions. Claude keeps them itself (a custom-title record in
// the transcript, so `claude --resume` shows the same name); Codex sessions are named
// in a small local file of ours, ~/.ugly-code/titles.json ({ v: 1, titles: {...} }).
// IO is injected so tests run against a temp home; a corrupt file is moved to .bak.
import { join } from 'node:path';
import { TITLE_MAX, TitlesFileSchema } from '../../../shared/harness/schemas';
import type { SessionRow } from '../../../shared/harness/types';
import type { FavoritesFs } from './favorites';

export function titlesPath(home: string): string {
  return join(home, '.ugly-code', 'titles.json');
}

/** One line, trimmed and cut to a length every list can show. */
export function cleanTitle(title: string): string {
  return title.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX).trim();
}

export async function readTitles(
  fs: FavoritesFs,
  home: string,
): Promise<Record<string, string>> {
  const path = titlesPath(home);
  let raw: string;
  try {
    raw = await fs.readFile(path);
  } catch (e) {
    if (
      typeof e === 'object' &&
      e !== null &&
      'code' in e &&
      e.code === 'ENOENT'
    )
      return {};
    throw e;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  const r = TitlesFileSchema.safeParse(parsed);
  if (r.success) return r.data.titles;
  console.error(
    `harness-index: ${path} is not a titles file; moved it to titles.json.bak`,
  );
  await fs.rename(path, `${path}.bak`);
  return {};
}

// One writer at a time: the page and a phone can both rename.
let writes: Promise<unknown> = Promise.resolve();

/** Names one session; null forgets its name. */
export function setTitle(
  fs: FavoritesFs,
  home: string,
  sessionId: string,
  title: string | null,
): Promise<void> {
  const run = writes.then(async () => {
    const titles = await readTitles(fs, home);
    if (title === null && !(sessionId in titles)) return;
    const next = Object.fromEntries(
      Object.entries(titles).filter(([id]) => id !== sessionId),
    );
    if (title !== null) next[sessionId] = title;
    const path = titlesPath(home);
    await fs.mkdir(join(home, '.ugly-code'));
    const tmp = `${path}.${String(process.pid)}.${Math.random().toString(36).slice(2)}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify({ v: 1, titles: next })}\n`);
    await fs.rename(tmp, path);
  });
  writes = run.catch(() => undefined);
  return run;
}

/** Codex rows with the names the user gave them here. */
export function applyTitles(
  rows: SessionRow[],
  titles: Record<string, string>,
): SessionRow[] {
  return rows.map((r) =>
    r.sessionId in titles ? { ...r, title: titles[r.sessionId] ?? r.title } : r,
  );
}

export const NOT_SAVED_YET =
  'This session has no messages yet. Send one, then rename it.';

/** Renames a session where its own agent (Claude) or ugly-code (Codex) keeps the name. */
export async function renameSessionTo(
  d: {
    rows: () => Promise<SessionRow[]>;
    renameClaude: (sessionId: string, title: string) => Promise<void>;
    fs: FavoritesFs;
    home: string;
  },
  sessionId: string,
  title: string,
): Promise<string> {
  const name = cleanTitle(title);
  if (name === '') throw new Error('Type a name first.');
  const row = (await d.rows()).find((r) => r.sessionId === sessionId);
  if (row === undefined) throw new Error(NOT_SAVED_YET);
  if (row.harness === 'codex') await setTitle(d.fs, d.home, sessionId, name);
  else await d.renameClaude(sessionId, name);
  return name;
}
