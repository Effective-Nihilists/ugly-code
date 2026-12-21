// Registry of conversation forkers, one per harness. Claude's is registered by
// importing ./claudeForker (not here), so the page bundle never pulls in the SDK.
import type { ConversationForker } from '../../../shared/harness/forks';
import type { HarnessKind } from '../../../shared/harness/types';

const forkers = new Map<HarnessKind, ConversationForker>();

export function registerForker(f: ConversationForker): void {
  forkers.set(f.harness, f);
}

export function forkerFor(h: HarnessKind): ConversationForker | undefined {
  return forkers.get(h);
}

export function canFork(h: HarnessKind): boolean {
  return forkers.has(h);
}

/**
 * Whether the session page offers Fork for this harness. The registry above is
 * filled only inside the harness-index task, so the page cannot ask it; both
 * harnesses register a forker there. Which turns fork is forkTurnAllowed's call
 * (shared/harness/forks.ts): a Codex fork needs a finished turn.
 */
const FORKABLE: ReadonlySet<HarnessKind> = new Set(['claude', 'codex']);

export function forkableHarness(h: HarnessKind): boolean {
  return FORKABLE.has(h);
}
