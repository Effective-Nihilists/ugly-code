// Decides how a file's bytes open in the Code view. Anything we could not write back
// byte for byte (invalid UTF-8, a BOM, CRLF endings) opens read-only, because the editor
// would normalise it on save.
export interface DecodedFile {
  text: string;
  /** False when saving from the editor could change the file's encoding or line endings. */
  editable: boolean;
}

export const LOCKED_NOTE =
  'Editing is off for this file to keep its encoding and line endings.';

export function decodeFile(bytes: Uint8Array): DecodedFile {
  const bom =
    bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf;
  let strict = true;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    strict = false;
    text = new TextDecoder().decode(bytes);
  }
  return { text, editable: strict && !bom && !text.includes('\r\n') };
}
