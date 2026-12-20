// Per-session spend file: ~/.ugly-code/asset-spend/<sessionId>.json. Never on ugly-code's server.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import {
  AssetSpendEntrySchema,
  BudgetCapSchema,
} from '../../../shared/harness/schemas';

export const SpendFileSchema = z.object({
  version: z.literal(1),
  sessionId: z.string(),
  cap: BudgetCapSchema,
  entries: z.array(AssetSpendEntrySchema),
  /** Absolute paths of files this session generated (the only record of it). */
  written: z.array(z.string()),
});
export type SpendFile = z.infer<typeof SpendFileSchema>;

export function spendPath(sessionId: string, home: string = homedir()): string {
  return join(home, '.ugly-code', 'asset-spend', `${sessionId}.json`);
}

function fresh(sessionId: string): SpendFile {
  return {
    version: 1,
    sessionId,
    cap: { kind: 'unset' },
    entries: [],
    written: [],
  };
}

/** What loadSpend found: the session's file, or a reason the file must be left alone. */
export type SpendLoad =
  | { ok: true; file: SpendFile }
  | {
      ok: false;
      /** An empty record with generation off; it must never be saved over the real file. */
      file: SpendFile;
      /** For the agent: why paid generation is off for this session. */
      message: string;
      /** The same for the user. */
      notice: string;
    };

function errCode(e: unknown): string | undefined {
  if (typeof e !== 'object' || e === null || !('code' in e)) return undefined;
  return typeof e.code === 'string' ? e.code : undefined;
}

/**
 * Never throws. Only a missing file (ENOENT) starts fresh. Any other read error, bad
 * JSON, an unknown version or another session's record is left untouched and turns paid
 * generation off for the session: replacing it would reset the cap and lose the record
 * of which files were generated.
 */
export async function loadSpend(
  sessionId: string,
  home: string = homedir(),
): Promise<SpendLoad> {
  const path = spendPath(sessionId, home);
  const unusable = (why: string): SpendLoad => ({
    ok: false,
    file: { ...fresh(sessionId), cap: { kind: 'off' } },
    message: `Not generated: the spend record at ${path} could not be read (${why}), so asset generation is off for this session. Tell the user; do not make the asset by hand instead.`,
    notice: `Generated assets are off for this session: the spend record at ${path} could not be read (${why}). It was left as it is.`,
  });
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (e) {
    const code = errCode(e);
    if (code === 'ENOENT') return { ok: true, file: fresh(sessionId) };
    console.error('asset spend: could not read the spend file', e);
    return unusable(code ?? (e instanceof Error ? e.message : String(e)));
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return unusable('it is not valid JSON');
  }
  const parsed = SpendFileSchema.safeParse(json);
  if (!parsed.success) {
    console.error('asset spend: unexpected spend file', parsed.error.issues);
    return unusable('it is not in a format this version of ugly-code knows');
  }
  if (parsed.data.sessionId !== sessionId)
    return unusable('it belongs to another session');
  return { ok: true, file: parsed.data };
}

let tmpCounter = 0;

export async function saveSpend(
  f: SpendFile,
  home: string = homedir(),
): Promise<void> {
  const path = spendPath(f.sessionId, home);
  await mkdir(join(home, '.ugly-code', 'asset-spend'), { recursive: true });
  tmpCounter += 1;
  const tmp = `${path}.${String(process.pid)}.${String(tmpCounter)}.tmp`;
  await writeFile(tmp, JSON.stringify(f, null, 2), 'utf8');
  await rename(tmp, path);
}
