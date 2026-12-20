// The harness a route names (`?harness=codex`), and its name in copy.
import type { HarnessKind } from './types';

/** `codex` only for exactly "codex"; anything else (or nothing) is Claude. */
export function harnessFromQuery(q: string | undefined): HarnessKind {
  return q === 'codex' ? 'codex' : 'claude';
}

export function harnessLabel(h: HarnessKind): 'Claude' | 'Codex' {
  return h === 'codex' ? 'Codex' : 'Claude';
}

/** The route query naming a harness: `{ h: 'codex' }` for Codex, nothing for Claude. */
export function harnessQuery(h: HarnessKind): { h?: 'codex' } {
  return h === 'codex' ? { h: 'codex' } : {};
}
