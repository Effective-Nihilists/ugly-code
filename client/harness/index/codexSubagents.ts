// Codex reads for the harness-index task that need more than a rollout's head:
// a sub-agent's history (spec ruling 11) and a fork side's title and last reply
// (forks spec ruling 12). Rollouts are found through the Home scan, which already
// knows every sub-agent rollout of a thread, and read incrementally (cached by
// path) through readSubagentItems.
import { z } from 'zod';
import type { ChatItem } from '../../../shared/harness/types';
import type { SubagentMetaSchema } from '../../../shared/harness/schemas';
import type { AdapterState } from '../claude/adapter';
import { CODEX_ROLLOUT, codexRolloutRunning } from './codexRolloutItems';
import { scanCodexSessions, type CodexDeps } from './codexSessions';
import { readSubagentItems, type TranscriptFormat } from './subagentHistory';

export const SUMMARY_CAP = 300;
const THREAD_ID = /^[0-9a-f-]{8,64}$/i;

type Meta = z.infer<typeof SubagentMetaSchema>;

export interface CodexSubagentHistory {
  meta: Meta | null;
  items: ChatItem[];
  omitted: number;
  bytes: number;
}

/** The rollout of thread `threadId` among `paths` (its name ends with -<threadId>.jsonl). */
export function rolloutOf(paths: string[], threadId: string): string | null {
  return paths.find((p) => p.endsWith(`-${threadId}.jsonl`)) ?? null;
}

/**
 * One Codex sub-agent's items from its own rollout, found under the session's
 * thread by the sub-agent's thread id (`agentId` on its card). meta null when the
 * rollout is not on disk (yet).
 */
export async function codexSubagentHistory(
  d: CodexDeps,
  sessionId: string,
  toolUseId: string,
  agentId: string | undefined,
): Promise<CodexSubagentHistory> {
  const none = { meta: null, items: [], omitted: 0, bytes: 0 };
  if (agentId === undefined || !THREAD_ID.test(agentId)) return none;
  const s = (await scanCodexSessions(d)).find((x) => x.sessionId === sessionId);
  const path = s ? rolloutOf(s.paths.slice(1), agentId) : null;
  if (path === null) return none;
  const h = await readSubagentItems(path, CODEX_ROLLOUT);
  return {
    meta: {
      agentId,
      toolUseId,
      description: '',
      background: false,
      finished: !codexRolloutRunning(h.state),
      path,
    },
    items: h.items,
    omitted: h.omitted,
    bytes: h.bytes,
  };
}

// ---- fork compare: the last reply after a turn ----

/** Per turn (1-based), the last assistant reply in it, capped; extends AdapterState for the reader's cache. */
interface ReplyState extends AdapterState {
  replies?: string[];
}

const ReplyRecordSchema = z.object({
  type: z.string(),
  payload: z
    .object({
      type: z.string().optional(),
      role: z.string().optional(),
      content: z
        .array(
          z.object({
            type: z.string(),
            text: z.string().optional().catch(undefined),
          }),
        )
        .optional()
        .catch(undefined),
    })
    .catch({}),
});

function repliesOf(s: AdapterState): string[] {
  return 'replies' in s && Array.isArray(s.replies)
    ? s.replies.filter((x): x is string => typeof x === 'string')
    : [];
}

/** Turns are counted by task_started (one per turn, as thread/turns/list counts them). */
export function foldReplies(s: AdapterState, rec: unknown): ReplyState {
  const r = ReplyRecordSchema.safeParse(rec);
  if (!r.success) return s;
  const replies = repliesOf(s);
  const p = r.data.payload;
  if (r.data.type === 'event_msg' && p.type === 'task_started')
    return { ...s, replies: [...replies, ''] };
  if (
    r.data.type === 'response_item' &&
    p.type === 'message' &&
    p.role === 'assistant'
  ) {
    const text = (p.content ?? [])
      .flatMap((c) =>
        c.type === 'output_text' && c.text !== undefined ? [c.text] : [],
      )
      .join('\n')
      .trim();
    if (text === '' || replies.length === 0) return s;
    const next = replies.slice();
    next[next.length - 1] = text.slice(0, SUMMARY_CAP);
    return { ...s, replies: next };
  }
  return s;
}

const CODEX_REPLIES: TranscriptFormat = {
  wanted: (head) =>
    head.includes('"type":"response_item"') ||
    head.includes('"type":"event_msg"'),
  fold: foldReplies,
};

/** The last reply in a turn after `afterTurn`, first SUMMARY_CAP chars; '' when none. */
export function lastReplyAfter(replies: string[], afterTurn: number): string {
  for (let i = replies.length - 1; i >= Math.max(0, afterTurn); i--)
    if (replies[i] !== '') return replies[i];
  return '';
}

/** A fork side's summary: its last reply since the fork point (forks spec ruling 12). */
export async function codexForkSummary(
  d: CodexDeps,
  sessionId: string,
  afterTurn: number,
): Promise<string> {
  const s = (await scanCodexSessions(d)).find((x) => x.sessionId === sessionId);
  const path = s?.paths[0];
  if (path === undefined) return '';
  // A separate cache entry from any sub-agent read: a fork's rollout is a top-level one.
  const h = await readSubagentItems(path, CODEX_REPLIES);
  return lastReplyAfter(repliesOf(h.state), afterTurn);
}

/** A thread's title as Home shows it; '' when it is not on disk. */
export async function codexTitle(
  d: CodexDeps,
  sessionId: string,
): Promise<string> {
  const s = (await scanCodexSessions(d)).find((x) => x.sessionId === sessionId);
  return s?.title ?? '';
}
