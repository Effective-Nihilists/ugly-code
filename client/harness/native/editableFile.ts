// Load and save a file for the file popup's editor. Same safety rules as the Code tab:
// writes only to a file whose real path is inside the session folder (re-checked at
// save time), read-only for bytes the editor could not write back unchanged (invalid
// UTF-8, BOM, CRLF), and the caller confirms before overwriting a file whose mtime moved.
// Reading is wider than writing: a file outside the folder still opens, read-only,
// with a one-line reason.
import { native } from 'ugly-app/native';
import { isInside } from '../assets/sessionAssets';
import { resolveInside } from './containment';
import { decodeFile, LOCKED_NOTE } from './textDecode';

export const MAX_EDIT_FILE_BYTES = 2 * 1024 * 1024;

export const OUTSIDE_NOTE =
  "Read-only: this file is outside the session's folder.";
export const LINK_OUT_NOTE =
  "Read-only: this file is a link that leads outside the session's folder.";

export type EditorLoad =
  | {
      kind: 'text';
      text: string;
      mtime: number;
      editable: boolean;
      lockNote: string | null;
    }
  | { kind: 'blocked'; reason: string };

/** Why a path may not be written, or null when it may. */
export async function writeBlockReason(
  path: string,
  cwd: string,
): Promise<string | null> {
  if (!isInside(path, cwd)) return OUTSIDE_NOTE;
  return (await resolveInside(path, cwd)) === null ? LINK_OUT_NOTE : null;
}

export async function loadEditableFile(
  path: string,
  cwd: string,
): Promise<EditorLoad> {
  try {
    const st = await native.fs.stat(path);
    if (!st.isFile) return { kind: 'blocked', reason: 'It is not a file.' };
    if (st.size > MAX_EDIT_FILE_BYTES)
      return { kind: 'blocked', reason: 'It is over 2 MB.' };
    const bytes = await native.fs.readFileBytes(path);
    if (bytes.includes(0))
      return { kind: 'blocked', reason: 'It is not a text file.' };
    const d = decodeFile(bytes);
    const block = await writeBlockReason(path, cwd);
    const lockNote = block ?? (d.editable ? null : LOCKED_NOTE);
    return {
      kind: 'text',
      text: d.text,
      mtime: st.mtimeMs,
      editable: lockNote === null,
      lockNote,
    };
  } catch {
    return { kind: 'blocked', reason: 'It could not be read.' };
  }
}

/** Write after re-checking containment; returns the new mtime. The caller has already done the mtime conflict check. */
export async function saveEditableFile(
  path: string,
  cwd: string,
  text: string,
): Promise<number> {
  const block = await writeBlockReason(path, cwd);
  if (block !== null) throw new Error(`${block} It was not written.`);
  await native.fs.writeFile(path, text);
  return (await native.fs.stat(path)).mtimeMs;
}
