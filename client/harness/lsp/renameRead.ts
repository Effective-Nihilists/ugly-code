// What a rename may edit: the text of a file, or why it stops the rename.
import type { CodeFileResult } from '../native/readCodeFile';

export type RenameRead =
  | { kind: 'text'; text: string }
  /** `why` follows the file name: "x.cs has line endings this editor cannot keep." */
  | { kind: 'refused'; why: string };

const BLOCKED = {
  binary: 'is not a text file',
  large: 'is over 2 MB',
  unreadable: 'could not be read',
  outside: 'is outside the session folder',
} as const;

export function renameRead(r: CodeFileResult): RenameRead {
  if (r.kind === 'blocked') return { kind: 'refused', why: BLOCKED[r.reason] };
  if (r.editable) return { kind: 'text', text: r.text };
  return {
    kind: 'refused',
    why: r.text.includes('\r\n')
      ? 'has line endings this editor cannot keep'
      : 'has an encoding this editor cannot keep',
  };
}
