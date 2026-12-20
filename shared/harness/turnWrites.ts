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
