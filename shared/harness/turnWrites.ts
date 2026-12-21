// The files the agent wrote in each turn, from its write tools (Write, Edit, the asset
// tools). The @ai scan credits a turn that has no snapshot with these, that turn only.
import { resolveInCwd } from './paths';
import type { ChatItem } from './types';

/** The scan request's cap on turns, and on paths per turn. */
export const TURN_PATHS_MAX = 5000;

export function turnWritePaths(
  items: readonly ChatItem[],
  cwd: string,
): { turn: number; paths: string[] }[] {
  const byTurn = new Map<number, Set<string>>();
  for (const it of items) {
    if (it.kind !== 'tool' || it.paths.length === 0) continue;
    const s = byTurn.get(it.turn) ?? new Set<string>();
    for (const p of it.paths) s.add(resolveInCwd(p, cwd));
    byTurn.set(it.turn, s);
  }
  // Inside the scan request's caps, so a huge session never fails the whole scan.
  return [...byTurn]
    .sort((a, b) => a[0] - b[0])
    .slice(-TURN_PATHS_MAX)
    .map(([turn, s]) => ({ turn, paths: [...s].slice(0, TURN_PATHS_MAX) }));
}

/** The most paths a "This session" diff asks about. */
export const WRITTEN_PATHS_MAX = 2000;

/**
 * Every file the session itself wrote (Write, Edit, MultiEdit, NotebookEdit, asset
 * tools; Codex file changes), absolute. Failed writes and turn rows are left out:
 * a turn row's snapshot paths can hold other sessions' edits made during the turn.
 */
export function sessionWrittenPaths(
  items: readonly ChatItem[],
  cwd: string,
): string[] {
  const out = new Set<string>();
  for (const it of items) {
    if (it.kind !== 'tool' || it.status === 'error') continue;
    for (const p of it.paths) out.add(resolveInCwd(p, cwd));
  }
  return [...out].slice(-WRITTEN_PATHS_MAX);
}
