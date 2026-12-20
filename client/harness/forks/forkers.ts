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
