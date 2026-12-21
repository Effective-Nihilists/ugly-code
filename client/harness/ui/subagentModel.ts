// Pure helpers for sub-agent cards and the read-only sub-agent view.
import type {
  ChatItem,
  ProxySnapshot,
  ProxyState,
  SubagentItem,
  SubagentStatus,
} from '../../../shared/harness/types';
import { parseResumedAgentId } from '../claude/subagentText';

export function runningSubagents(items: ChatItem[]): SubagentItem[] {
  return items.filter(
    (i): i is SubagentItem => i.kind === 'subagent' && i.status === 'running',
  );
}

/** A card as shown: once the session has failed nothing of it runs any more. */
export function shownSubagent(
  c: SubagentItem,
  state: ProxyState,
): SubagentItem {
  return state === 'error' && c.status === 'running'
    ? { ...c, status: 'stopped' }
    : c;
}

/** Every running sub-agent of a session, the ones started by sub-agents too. */
export function sessionRunningAgents(
  snap: Pick<ProxySnapshot, 'items' | 'state' | 'nestedAgents'>,
): SubagentItem[] {
  if (snap.state === 'error') return [];
  return [
    ...runningSubagents(snap.items),
    ...runningSubagents(snap.nestedAgents ?? []),
  ];
}

/**
 * SendMessage calls that messaged a known sub-agent, by tool id: the chat shows that
 * agent's card there, since a resumed agent runs again long after its Agent call.
 */
export function messagedCards(
  items: ChatItem[],
  nested: SubagentItem[] = [],
): Map<string, SubagentItem> {
  const cards = [
    ...items.filter((i): i is SubagentItem => i.kind === 'subagent'),
    ...nested,
  ];
  const out = new Map<string, SubagentItem>();
  if (cards.length === 0) return out;
  const find = (ref: string): SubagentItem | undefined =>
    ref === ''
      ? undefined
      : cards.find(
          (c) => c.agentId === ref || c.taskId === ref || c.id === ref,
        );
  for (const it of items) {
    if (it.kind !== 'tool' || it.name !== 'SendMessage') continue;
    const resumed =
      it.resultText !== undefined
        ? parseResumedAgentId(it.resultText)
        : undefined;
    const to = typeof it.input.to === 'string' ? it.input.to : '';
    const card =
      (resumed !== undefined ? find(resumed) : undefined) ?? find(to);
    if (card !== undefined) out.set(it.id, card);
  }
  return out;
}

/** How long it ran (or has been running); undefined when no start time is known. */
export function elapsedMs(c: SubagentItem, now: number): number | undefined {
  if (c.status === 'running')
    return c.startedAt === undefined
      ? undefined
      : Math.max(0, now - c.startedAt);
  if (c.durationMs !== undefined) return c.durationMs;
  if (c.startedAt !== undefined && c.endedAt !== undefined)
    return Math.max(0, c.endedAt - c.startedAt);
  return undefined;
}

const pad = (n: number): string => String(n).padStart(2, '0');

export function formatElapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${pad(s % 60)}s`;
  return `${Math.floor(m / 60)}h ${pad(m % 60)}m`;
}

const LABELS: Record<SubagentStatus, string> = {
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
};

export function statusLabel(s: SubagentStatus): string {
  return LABELS[s];
}

/** "Explore · sonnet · background"; "Agent" when nothing is known. */
export function subagentKindLine(c: SubagentItem): string {
  const parts = [
    c.subagentType,
    c.model,
    c.background ? 'background' : undefined,
  ].filter((x): x is string => typeof x === 'string' && x !== '');
  return parts.length ? parts.join(' · ') : 'Agent';
}

/** Transcript items in order with live items upserted by id; a finished tool row is never turned back to running. */
export function mergeSubagentItems(
  file: ChatItem[],
  live: ChatItem[],
): ChatItem[] {
  const out = [...file];
  const index = new Map(out.map((it, i) => [it.id, i]));
  for (const it of live) {
    const i = index.get(it.id);
    if (i === undefined) {
      index.set(it.id, out.length);
      out.push(it);
      continue;
    }
    const prev = out[i];
    if (
      prev.kind === 'tool' &&
      it.kind === 'tool' &&
      prev.status !== 'running' &&
      it.status === 'running'
    )
      continue;
    out[i] = it;
  }
  return out;
}

/** What the view shows: the prompt first when the transcript lacks it; the report when there is no transcript at all. */
export function viewItems(
  items: ChatItem[],
  card: SubagentItem | undefined,
): ChatItem[] {
  if (card === undefined) return items;
  const out = [...items];
  if (out[0]?.kind !== 'user' && card.prompt !== '') {
    out.unshift({
      kind: 'user',
      id: `prompt-${card.id}`,
      turn: 0,
      text: card.prompt,
    });
  }
  if (
    card.report !== undefined &&
    card.status !== 'running' &&
    !items.some((i) => i.kind === 'assistant')
  ) {
    out.push({
      kind: 'assistant',
      id: `report-${card.id}`,
      turn: 0,
      text: card.report,
    });
  }
  return out;
}
