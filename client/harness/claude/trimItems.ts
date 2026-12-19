// Caps for chat items kept for sub-agents (in the proxy and the index task), so a
// long-running sub-agent cannot hold megabytes of tool input in memory.
import type { ChatItem } from '../../../shared/harness/types';

export const INPUT_CAP = 400;
export const TEXT_CAP = 20_000;

function cap(text: string, n: number): string {
  return text.length > n ? `${text.slice(0, n)}…` : text;
}

function trimInput(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(input)) {
    if (typeof val === 'string') out[k] = cap(val, INPUT_CAP);
    else if (val !== null && typeof val === 'object') {
      const j = JSON.stringify(val);
      out[k] = j.length > INPUT_CAP ? cap(j, INPUT_CAP) : val;
    } else out[k] = val;
  }
  return out;
}

/** Tool inputs cut to INPUT_CAP chars per field, message text to TEXT_CAP. */
export function trimItem(it: ChatItem): ChatItem {
  switch (it.kind) {
    case 'tool':
      return { ...it, input: trimInput(it.input) };
    case 'assistant':
    case 'user':
      return it.text.length > TEXT_CAP
        ? { ...it, text: cap(it.text, TEXT_CAP) }
        : it;
    default:
      return it;
  }
}
