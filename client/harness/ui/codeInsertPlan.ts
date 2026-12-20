// Where and how the Code view inserts an @ai comment. Pure: the view decides what a
// locked (read-only) file does and asks in chat before it calls this.
import {
  commentStyleFor,
  styleFromOpener,
  type AiOpener,
} from '../../../shared/harness/aiComments';
import { aiBody, aiCommentLines } from '../../../shared/harness/aiCommentEdits';

export type CodeInsertPlan =
  | { kind: 'insert'; beforeLine: number; lines: string[]; body: string }
  | { kind: 'ask' }
  | { kind: 'pick' };

export function codeInsertPlan(
  path: string,
  text: string,
  startLine: number,
  endLine: number,
  typed: string,
  opener?: AiOpener,
): CodeInsertPlan {
  const fileLines = text.split(/\r?\n/);
  const found = commentStyleFor(path, fileLines, startLine);
  if (found === 'none') return { kind: 'ask' };
  if (found === 'unknown' && opener === undefined) return { kind: 'pick' };
  const style = found === 'unknown' ? styleFromOpener(opener ?? '//') : found;
  const indent = /^[ \t]*/.exec(fileLines[startLine - 1] ?? '')?.[0] ?? '';
  const body = aiBody({ text: typed, rangeLines: endLine - startLine + 1 });
  return {
    kind: 'insert',
    beforeLine: startLine,
    lines: aiCommentLines(style, indent, body),
    body,
  };
}
