import type {
  AgentRow,
  ChatItem,
  SubagentItem,
} from '../../../shared/harness/types';

/** Only send navigation metadata to session lists, never prompts or reports. */
export function agentRow(a: SubagentItem): AgentRow {
  return {
    id: a.id,
    description: (a.description || (a.subagentType ?? 'Agent')).slice(0, 160),
    status: a.status,
  };
}

export function agentActivity(
  items: Map<string, ChatItem>,
  subs?: Iterable<{ items: Map<string, ChatItem> }>,
) {
  const all = new Map<string, SubagentItem>();
  const add = (group: Map<string, ChatItem>) => {
    for (const it of group.values())
      if (it.kind === 'subagent') all.set(it.id, it);
  };
  add(items);
  if (subs) for (const sub of subs) add(sub.items);
  if (!all.size) return {};
  const cards = [...all.values()];
  const active = cards.filter((a) => a.status === 'running');
  const agentRows = cards.map(agentRow);
  if (!active.length) return { agentRows };
  return {
    agentRows,
    agents: active.length,
    agentNames: active
      .slice(0, 3)
      .map((a) => (a.subagentType ?? (a.description || 'Agent')).slice(0, 48)),
  };
}
