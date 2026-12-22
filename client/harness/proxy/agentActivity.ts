import type { ChatItem, SubagentItem } from '../../../shared/harness/types';

export function agentActivity(
  items: Map<string, ChatItem>,
  subs?: Iterable<{ items: Map<string, ChatItem> }>,
) {
  const active = new Map<string, SubagentItem>();
  const add = (group: Map<string, ChatItem>) => {
    for (const it of group.values())
      if (it.kind === 'subagent' && it.status === 'running')
        active.set(it.id, it);
  };
  add(items);
  if (subs) for (const sub of subs) add(sub.items);
  if (!active.size) return {};
  return {
    agents: active.size,
    agentNames: [...active.values()]
      .slice(0, 3)
      .map((a) => (a.subagentType ?? (a.description || 'Agent')).slice(0, 48)),
  };
}
