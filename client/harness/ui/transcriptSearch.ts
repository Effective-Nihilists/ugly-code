import type { ChatItem } from '../../../shared/harness/types';
import { cleanInput } from '../../../shared/harness/richOutput';

function fields(it: ChatItem): (string | undefined)[] {
  switch (it.kind) {
    case 'user':
      return [it.text];
    case 'assistant':
      return [it.text, ...(it.blocks ?? []).flatMap((b) => [b.text, b.href])];
    case 'tool':
      return [
        it.name,
        it.resultText,
        ...it.paths,
        ...(it.links ?? []),
        ...(it.blocks ?? []).flatMap((b) => [b.text, b.href]),
        JSON.stringify(cleanInput(it.input)),
      ];
    case 'subagent':
      return [
        it.description,
        it.prompt,
        it.activity,
        it.report,
        it.subagentType,
        it.model,
      ];
    case 'turnEnd':
      return [];
  }
}

function excerpt(item: ChatItem, q: string) {
  for (const text of fields(item)) {
    if (!text) continue;
    const at = text.toLowerCase().indexOf(q);
    if (at < 0) continue;
    const end = at + Math.min(q.length, 80) + 35;
    return (
      (at > 35 ? '…' : '') +
      text.slice(Math.max(0, at - 35), end) +
      (end < text.length ? '…' : '')
    );
  }
  return null;
}

// Paging and live updates replace individual items. Only inspect each item's
// potentially large output once for the current query.
export function transcriptSearch(query: string) {
  const q = query.trim().toLowerCase();
  const cache = new WeakMap<ChatItem, string | null>();
  return (items: readonly ChatItem[]) => {
    const hits: { item: ChatItem; excerpt: string }[] = [];
    if (!q) return hits;
    for (const item of items) {
      let text = cache.get(item);
      if (text === undefined) {
        text = excerpt(item, q);
        cache.set(item, text);
      }
      if (text !== null) hits.push({ item, excerpt: text });
    }
    return hits.reverse();
  };
}
