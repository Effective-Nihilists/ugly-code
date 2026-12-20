// The @ai message put in the composer, its parser, the reply block parser and the
// outcome helpers. Pure text, shared by desktop and phone. Must not import runtime
// values from aiComments.ts (which re-exports this module).

import { z } from 'zod';
import { isAbsolutePath, isInside, normalize, resolveInCwd } from './paths';
import type { ChatItem } from './types';

export const AI_FIRST_LINE =
  'Please handle these @ai comments. Each one is a request or a question from me,';

const SECOND_LINE = 'written as a code comment about the code right below it.';
const FENCE = '```';
const BODY_LIMIT = 300;
const CUT_SUFFIX = ' (continues in the file)';

const INSTRUCTIONS = `How to handle them:
- A request: make the change, then delete the comment.
- A question: answer it in your reply, then delete the comment. Change code only if
  the answer shows a bug I would want fixed, and say so.
- If you think it should not be done: leave the comment and the code as they are,
  and say why.
- If you need a decision from me: leave the comment and ask.
- Only touch the @ai comments listed here; leave any others. Do not commit unless a
  comment asks you to.
- End your reply with this block, one entry per number:
${FENCE}ai-comments
[{"n":1,"status":"answered","reply":"..."},{"n":2,"status":"done","reply":"..."}]
${FENCE}
status is one of: done, answered, declined, needs_you. reply is one or two
sentences: what you changed, your answer, why not, or your question.`;

export interface AiMessageInput {
  absPath: string;
  line: number;
  body: string;
}

export interface AiSentRef {
  n: number;
  /** As shown in the message. */
  path: string;
  line: number;
  /** As shown, may end in " (continues in the file)". */
  body: string;
}

function collapse(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function displayPath(absPath: string, cwd: string): string {
  if (cwd !== '' && isInside(absPath, cwd)) {
    const root = normalize(cwd);
    const p = normalize(absPath);
    if (p !== root)
      return p.slice(root.endsWith('/') ? root.length : root.length + 1);
  }
  return absPath;
}

export function aiCommentsMessage(
  comments: AiMessageInput[],
  targetCwd: string,
): { text: string; refs: AiSentRef[] } {
  const refs: AiSentRef[] = comments.map((c, i) => {
    const flat = collapse(c.body);
    const body =
      flat.length > BODY_LIMIT
        ? `${flat.slice(0, BODY_LIMIT)}${CUT_SUFFIX}`
        : flat;
    return {
      n: i + 1,
      path: displayPath(c.absPath, targetCwd),
      line: c.line,
      body,
    };
  });
  const list = refs
    .map((r) => `${r.n}. ${r.path}:${r.line} "${r.body}"`)
    .join('\n');
  const text = `${AI_FIRST_LINE}\n${SECOND_LINE}\n\n${list}\n\n${INSTRUCTIONS}`;
  return { text, refs };
}

function parseListLine(line: string): AiSentRef | null {
  const m = /^(\d+)\. (.*)$/.exec(line);
  if (!m) return null;
  const rest = m[2];
  const q = rest.indexOf(' "');
  if (q < 0 || !rest.endsWith('"') || rest.length < q + 3) return null;
  const head = rest.slice(0, q);
  const loc = /^(.+):(\d+)$/.exec(head);
  if (!loc) return null;
  return {
    n: Number(m[1]),
    path: loc[1],
    line: Number(loc[2]),
    body: rest.slice(q + 2, -1),
  };
}

/** The list lines of a message the builder made; null for anything else, including an edited list. */
export function parseSentMessage(text: string): AiSentRef[] | null {
  const lines = text.split(/\r?\n/);
  if (lines[0] !== AI_FIRST_LINE) return null;
  const refs: AiSentRef[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (line === 'How to handle them:') break;
    if (i === 1 || line.trim() === '') continue;
    const ref = parseListLine(line);
    if (!ref) return null;
    refs.push(ref);
  }
  return refs.length > 0 ? refs : null;
}

export type AiStatus = 'done' | 'answered' | 'declined' | 'needs_you';

export const AiReplyBlockSchema = z.array(
  z.object({
    n: z.number().int().positive(),
    status: z.enum(['done', 'answered', 'declined', 'needs_you']),
    reply: z.string(),
  }),
);
export type AiReplyEntry = z.infer<typeof AiReplyBlockSchema>[number];

interface BlockSpan {
  start: number;
  end: number;
  json: string;
}

/** First fenced block with info string ai-comments (fence of 3 or more backticks). */
function locateBlock(lines: string[]): BlockSpan | null {
  for (let i = 0; i < lines.length; i++) {
    const open = /^(`{3,})ai-comments[ \t]*$/.exec(lines[i] ?? '');
    if (!open) continue;
    const len = open[1].length;
    for (let j = i + 1; j < lines.length; j++) {
      const close = /^(`{3,})[ \t]*$/.exec(lines[j] ?? '');
      if (close && close[1].length >= len) {
        return { start: i, end: j, json: lines.slice(i + 1, j).join('\n') };
      }
    }
    return null;
  }
  return null;
}

export function findReplyBlock(
  text: string,
): { entries: AiReplyEntry[] } | { error: 'bad-json' } | null {
  const span = locateBlock(text.split(/\r?\n/));
  if (!span) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(span.json);
  } catch {
    return { error: 'bad-json' };
  }
  const parsed = AiReplyBlockSchema.safeParse(raw);
  return parsed.success ? { entries: parsed.data } : { error: 'bad-json' };
}

export function stripReplyBlock(text: string): string {
  const lines = text.split(/\r?\n/);
  const span = locateBlock(lines);
  if (!span) return text;
  const before = lines.slice(0, span.start);
  const after = lines.slice(span.end + 1);
  while (before.length > 0 && (before[before.length - 1] ?? '').trim() === '')
    before.pop();
  while (after.length > 0 && (after[0] ?? '').trim() === '') after.shift();
  const parts: string[] = [];
  if (before.length > 0) parts.push(before.join('\n'));
  if (after.length > 0) parts.push(after.join('\n'));
  return parts.join('\n\n');
}

export interface AiRound {
  userItemId: string;
  turn: number;
  refs: AiSentRef[];
  replyItemId: string | null;
  result: 'parsed' | 'no-block' | 'bad-json' | 'waiting';
  entries: Map<number, AiReplyEntry>;
  ended: boolean;
}

export function aiRounds(items: ChatItem[]): AiRound[] {
  const rounds: AiRound[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.kind !== 'user') continue;
    const refs = parseSentMessage(it.text);
    if (!refs) continue;
    let replyItemId: string | null = null;
    let block: ReturnType<typeof findReplyBlock> = null;
    let ended = false;
    for (let j = i + 1; j < items.length; j++) {
      const next = items[j];
      if (next.kind === 'user') {
        ended = true;
        break;
      }
      if (next.kind === 'turnEnd' && next.turn === it.turn) ended = true;
      if (next.kind === 'assistant' && replyItemId === null) {
        const found = findReplyBlock(next.text);
        if (found) {
          block = found;
          replyItemId = next.id;
        }
      }
    }
    const entries = new Map<number, AiReplyEntry>();
    let result: AiRound['result'];
    if (block && 'entries' in block) {
      for (const e of block.entries) if (!entries.has(e.n)) entries.set(e.n, e);
      result = 'parsed';
    } else if (block) result = 'bad-json';
    else result = ended ? 'no-block' : 'waiting';
    rounds.push({
      userItemId: it.id,
      turn: it.turn,
      refs,
      replyItemId,
      result,
      entries,
      ended,
    });
  }
  return rounds;
}

export type FileCheck = 'present' | 'gone' | 'unknown';

export function refAbsPath(ref: AiSentRef, cwd: string): string {
  return isAbsolutePath(ref.path) ? ref.path : resolveInCwd(ref.path, cwd);
}

function bodyMatches(refBody: string, scanBody: string): boolean {
  const ref = collapse(refBody);
  const scan = collapse(scanBody);
  const suffix = collapse(CUT_SUFFIX);
  if (ref.endsWith(suffix)) {
    const prefix = ref.slice(0, ref.length - suffix.length).trim();
    return prefix !== '' && scan.startsWith(prefix);
  }
  return ref === scan;
}

export function checkRef(
  ref: AiSentRef,
  cwd: string,
  scan: { absPath: string; body: string }[] | null,
): FileCheck {
  if (scan === null) return 'unknown';
  const abs = normalize(refAbsPath(ref, cwd));
  let elsewhere = false;
  for (const s of scan) {
    if (!bodyMatches(ref.body, s.body)) continue;
    if (normalize(s.absPath) === abs) return 'present';
    elsewhere = true;
  }
  return elsewhere ? 'present' : 'gone';
}

export type OutcomeFlag = 'still-in-file' | 'comment-removed' | null;

export function outcomeFlag(
  status: AiStatus | undefined,
  check: FileCheck,
): OutcomeFlag {
  if ((status === 'done' || status === 'answered') && check === 'present')
    return 'still-in-file';
  if ((status === 'declined' || status === 'needs_you') && check === 'gone') {
    return 'comment-removed';
  }
  return null;
}

const SUMMARY_ORDER: [AiStatus, string][] = [
  ['done', 'done'],
  ['answered', 'answered'],
  ['declined', 'declined'],
  ['needs_you', 'needs you'],
];

export function outcomeSummary(round: AiRound): string {
  const counts = new Map<AiStatus, number>();
  for (const e of round.entries.values())
    counts.set(e.status, (counts.get(e.status) ?? 0) + 1);
  return SUMMARY_ORDER.filter(([s]) => counts.has(s))
    .map(([s, label]) => `${counts.get(s)} ${label}`)
    .join(', ');
}
