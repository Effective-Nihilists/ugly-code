// Pure rules of the @ai send sheet and tray: default ticks, scopes, size limits and
// the outcome a sent comment got. No React, no I/O.
import type {
  AiComment,
  AiScan,
} from '../../../shared/harness/aiCommentSchemas';
import { defaultTicked } from '../../../shared/harness/aiCommentSchemas';
import {
  aiRounds,
  checkRef,
  refAbsPath,
  type AiStatus,
} from '../../../shared/harness/aiCommentsMessage';
import { MAX_CALL_BYTES } from '../../../shared/harness/remote';
import { harnessLabel } from '../../../shared/harness/harnessRoute';
import type { ChatItem, HarnessKind } from '../../../shared/harness/types';

export type AiScope = 'repo' | 'session' | 'file';

/** Identity of a comment: absolute path plus line. */
export function commentKey(c: { absPath: string; line: number }): string {
  return `${c.absPath}:${c.line}`;
}

export function initialTicks(scan: AiScan): Set<string> {
  return new Set(scan.comments.filter(defaultTicked).map(commentKey));
}

export function inScope(
  c: AiComment,
  scope: AiScope,
  filePath?: string,
): boolean {
  if (scope === 'session') return c.inSessionChange;
  if (scope === 'file' && filePath !== undefined) return c.absPath === filePath;
  return true;
}

/** A send-sheet target pill: the session's title (else its id's start), and "· Codex" for Codex. */
export function targetLabel(s: {
  sessionId: string;
  title: string;
  harness?: HarnessKind;
}): string {
  const name = s.title === '' ? s.sessionId.slice(0, 8) : s.title;
  return s.harness === 'codex' ? `${name} · ${harnessLabel(s.harness)}` : name;
}

export const SIZE_WARN_CHARS = 40_000;

export function sizeNote(text: string): string | null {
  return text.length > SIZE_WARN_CHARS
    ? `This message is long (${text.length} characters). The phone cannot send it.`
    : null;
}

/** The phone's call limit, minus room for the envelope. */
export function phoneTooBig(text: string): boolean {
  return new TextEncoder().encode(text).length > MAX_CALL_BYTES - 2048;
}

const LABEL: Record<AiStatus, string> = {
  done: 'Done',
  answered: 'Answered',
  declined: 'Declined',
  needs_you: 'Needs you',
};

/** "Needs you: <reply>" for a comment still in the scan that this session's latest
 *  matching sent round answered; null when no round has an outcome for it. */
export function outcomeFor(
  c: AiComment,
  items: ChatItem[],
  cwd: string,
): string | null {
  const rounds = aiRounds(items);
  for (let i = rounds.length - 1; i >= 0; i--) {
    const r = rounds[i];
    if (r.result !== 'parsed') continue;
    for (const ref of r.refs) {
      if (refAbsPath(ref, cwd) !== c.absPath) continue;
      if (checkRef(ref, cwd, [c]) !== 'present') continue;
      const e = r.entries.get(ref.n);
      if (e) return `${LABEL[e.status]}: ${e.reply}`;
    }
  }
  return null;
}

/** What an edit or remove writes against: the comment as the user saw it when they opened
 *  the action, so a rescan that puts another comment on that line cannot redirect the write. */
export interface AiEditTarget {
  absPath: string;
  line: number;
  rawLines: string[];
  body: string;
}

export function captureTarget(c: AiComment): AiEditTarget {
  return {
    absPath: c.absPath,
    line: c.line,
    rawLines: [...c.rawLines],
    body: c.body,
  };
}
