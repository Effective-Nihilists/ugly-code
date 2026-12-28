import { cliRequestOf } from '../../../shared/harness/cliRequest';
import { presentationOf } from '../../../shared/harness/presentation';
// Short human text for a tool call: what it runs or touches.
import type {
  ChatItem,
  ProxyState,
  SubagentItem,
} from '../../../shared/harness/types';
import {
  ASSET_TOOL_PREFIX,
  assetToolName,
} from '../../../shared/harness/assets';
export function toolTarget(input: Record<string, unknown>): string {
  for (const k of [
    'command',
    'file_path',
    'path',
    'notebook_path',
    'pattern',
    'url',
    'query',
  ]) {
    const v = input[k];
    if (typeof v === 'string' && v !== '') return v;
  }
  const s = JSON.stringify(input);
  return s.length > 200 ? `${s.slice(0, 200)}...` : s;
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/** "mcp__ugly_assets__generate_image" -> "Generate image". */
export function assetToolTitle(name: string): string | null {
  if (!name.startsWith(ASSET_TOOL_PREFIX)) return null;
  const words = name.slice(ASSET_TOOL_PREFIX.length).replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function toolVerb(name: string): string {
  const asset = assetToolTitle(name);
  if (asset !== null) return asset;
  if (name === 'Bash') return 'Ran';
  if (EDIT_TOOLS.has(name)) return 'Edited';
  if (name === 'Read') return 'Read';
  if (name === 'Grep' || name === 'Glob') return 'Searched';
  return name;
}

export function approvalTitle(name: string): string {
  if (name === 'Bash') return 'Run this command?';
  if (EDIT_TOOLS.has(name)) return 'Edit this file?';
  if (name === assetToolName('blender_run')) return 'Run this Blender script?';
  const asset = assetToolTitle(name);
  if (asset !== null) return `${asset}?`;
  return `Allow ${name}?`;
}

export function waiting(askedAt: number, now: number): string {
  const min = Math.floor((now - askedAt) / 60_000);
  return min < 1 ? 'waiting now' : `waiting ${min} min`;
}

export type ToolItem = Extract<ChatItem, { kind: 'tool' }>;

/**
 * A tool call as shown: one without a result is running only while its own turn is.
 * Once the session is idle or failed, or a later turn has started, it was stopped.
 */
export function shownTool(
  t: ToolItem,
  state: ProxyState,
  lastTurn: number,
): ToolItem {
  return t.status === 'running' &&
    (state === 'idle' || state === 'error' || t.turn < lastTurn)
    ? { ...t, status: 'error', stopped: true }
    : t;
}

/** What a step that is not done says beside it. */
export function toolStateLabel(t: ToolItem): string | null {
  if (t.status === 'running') return 'running';
  if (t.status === 'error') return t.stopped === true ? 'stopped' : 'failed';
  return null;
}

const ONE_LINE_MAX = 300;

/** A command on one line: a script's line breaks become spaces, a long one is cut. */
export function oneLineTarget(target: string): string {
  const s = target
    .slice(0, ONE_LINE_MAX * 2)
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > ONE_LINE_MAX ? s.slice(0, ONE_LINE_MAX) : s;
}

/** A chat row: an item as it is, or a run of tool calls shown as one summary. */
export type ChatRow =
  | { kind: 'item'; id: string; item: ChatItem }
  | { kind: 'tools'; id: string; turn: number; tools: ToolItem[] }
  /** A SendMessage to a known sub-agent: that agent's card, keyed by the tool id. */
  | { kind: 'agent'; id: string; card: SubagentItem };

/**
 * Consecutive tool calls of one turn become one group, keyed by its first tool.
 * A tool in `agents` (a SendMessage to a known sub-agent) is that agent's card instead.
 */
export function groupToolRuns(
  items: ChatItem[],
  agents?: ReadonlyMap<string, SubagentItem>,
): ChatRow[] {
  const out: ChatRow[] = [];
  for (const it of items) {
    const last = out.at(-1);
    const card = it.kind === 'tool' ? agents?.get(it.id) : undefined;
    if (card !== undefined) {
      out.push({ kind: 'agent', id: it.id, card });
      continue;
    }
    if (it.kind === 'tool' && !presentationOf(it) && !cliRequestOf(it)) {
      if (last?.kind === 'tools' && last.turn === it.turn) {
        last.tools.push(it);
        continue;
      }
      out.push({
        kind: 'tools',
        id: `tools-${it.id}`,
        turn: it.turn,
        tools: [it],
      });
      continue;
    }
    out.push({ kind: 'item', id: it.id, item: it });
  }
  return out;
}

function toolKind(name: string): {
  key: string;
  verb: string;
  noun?: [string, string];
} {
  if (name === 'Bash')
    return { key: 'bash', verb: 'ran', noun: ['command', 'commands'] };
  if (EDIT_TOOLS.has(name))
    return { key: 'edit', verb: 'edited', noun: ['file', 'files'] };
  if (name === 'Read')
    return { key: 'read', verb: 'read', noun: ['file', 'files'] };
  if (name === 'Grep' || name === 'Glob')
    return { key: 'search', verb: 'searched' };
  const asset = assetToolTitle(name);
  if (asset !== null) return { key: name, verb: asset.toLowerCase() };
  return { key: name, verb: `used ${name}` };
}

/** "Ran 3 commands, read 2 files": what a group of tool calls did, in plain words. */
export function toolGroupSummary(tools: { name: string }[]): string {
  const counts = new Map<
    string,
    { verb: string; noun?: [string, string]; n: number }
  >();
  for (const t of tools) {
    const k = toolKind(t.name);
    const c = counts.get(k.key);
    if (c) c.n += 1;
    else
      counts.set(k.key, {
        verb: k.verb,
        ...(k.noun ? { noun: k.noun } : {}),
        n: 1,
      });
  }
  const parts = [...counts.values()].map((c) => {
    if (c.noun) return `${c.verb} ${c.n} ${c.n === 1 ? c.noun[0] : c.noun[1]}`;
    return c.n === 1 ? c.verb : `${c.verb} ${c.n} times`;
  });
  const s = parts.join(', ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}
