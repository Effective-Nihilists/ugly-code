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

/** Never throws: a missing, corrupt or foreign file starts fresh (a bad one is kept as .json.bad). */
export async function loadSpend(
  sessionId: string,
  home: string = homedir(),
): Promise<SpendFile> {
  const path = spendPath(sessionId, home);
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    return fresh(sessionId);
  }
  let good: SpendFile | undefined;
  try {
    const parsed = SpendFileSchema.safeParse(JSON.parse(text));
    if (parsed.success && parsed.data.sessionId === sessionId)
      good = parsed.data;
  } catch {
    // bad JSON: handled below
  }
  if (good) return good;
  try {
    await rename(path, `${path}.bad`);
  } catch (e) {
    console.error('asset spend: could not set aside bad file', e);
  }
  return fresh(sessionId);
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
