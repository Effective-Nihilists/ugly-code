// Answers "what did this session change" for the harness-index task: finds the
// session's transcripts (Claude's or Codex's), reads them and asks git. The answer is
// shared by calls that arrive together (Code, Changes and its repo list open at once)
// and kept for a moment, since the git part can take a second or two.
import {
  SessionWorkPayloadSchema,
  type SessionWorkReplySchema,
} from '../../../shared/harness/schemas';
import type { z } from 'zod';
import { isInside } from '../../../shared/harness/paths';
import {
  claudeConfigDir,
  claudeTranscripts,
  readEvidence,
} from './sessionEvidence';
import { findSessionWork, type SessionWork } from './sessionWork';

export type WorkReader = (
  cwd: string,
  sessionId: string,
) => Promise<SessionWork>;
export type SessionWorkReply = z.infer<typeof SessionWorkReplySchema>;

const FRESH_MS = 4000;
const KEPT = 20;
/** The desktop page's limit; a phone's is far smaller (one relay frame). */
export const WORK_CHARS_MAX = 2_000_000;

export function createWorkReader(d: {
  home: string;
  /** A Codex session's rollouts, sub-agents' too; [] when there is no such session. */
  codexPaths: (sessionId: string) => Promise<string[]>;
  configDir?: () => string;
  now?: () => number;
}): WorkReader {
  const now = d.now ?? Date.now;
  const cache = new Map<
    string,
    { done: number | null; work: Promise<SessionWork> }
  >();
  return (cwd, sessionId) => {
    const key = `${sessionId}\0${cwd}`;
    const hit = cache.get(key);
    if (hit !== undefined && (hit.done === null || now() - hit.done < FRESH_MS))
      return hit.work;
    const work = (async () => {
      let paths = await claudeTranscripts(
        (d.configDir ?? claudeConfigDir)(),
        sessionId,
      );
      if (paths.length === 0) paths = await d.codexPaths(sessionId);
      return findSessionWork(cwd, await readEvidence(paths), d.home);
    })();
    const entry: { done: number | null; work: Promise<SessionWork> } = {
      done: null,
      work,
    };
    cache.set(key, entry);
    work.then(
      () => {
        entry.done = now();
      },
      () => {
        if (cache.get(key) === entry) cache.delete(key);
      },
    );
    for (const k of cache.keys()) {
      if (cache.size <= KEPT) break;
      cache.delete(k);
    }
    return work;
  };
}

/** The page's own list of written paths, plus everything else the session changed. */
export function mergeWork(paths: string[], work: SessionWork): string[] {
  return [
    ...new Set([
      ...paths.map((p) => work.moved.get(p) ?? p),
      ...work.files.map((f) => f.path),
      ...work.absent,
    ]),
  ];
}

/** The reply for a page, with its lists cut so it stays under `maxChars`. */
export function workReply(
  work: SessionWork,
  cwd: string,
  maxChars = WORK_CHARS_MAX,
): SessionWorkReply {
  let left = maxChars;
  const take = <T>(all: T[], size: (t: T) => number): T[] => {
    const out: T[] = [];
    for (const t of all) {
      left -= size(t);
      if (left < 0) break;
      out.push(t);
    }
    return out;
  };
  const files = take(work.files, (f) => f.path.length + 50);
  return {
    files,
    filesOmitted: work.files.length - files.length,
    moved: take([...work.moved], ([a, b]) => a.length + b.length + 8),
    absent: take(work.absent, (p) => p.length + 4),
    absentInside: work.absent.filter((p) => isInside(p, cwd)).length,
    commands: work.commands,
  };
}

export async function handleSessionWork(
  p: unknown,
  read: WorkReader,
): Promise<SessionWorkReply | { error: string }> {
  const r = SessionWorkPayloadSchema.safeParse(p);
  if (!r.success) return { error: 'Invalid sessionWork request' };
  try {
    return workReply(await read(r.data.cwd, r.data.sessionId), r.data.cwd);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}
