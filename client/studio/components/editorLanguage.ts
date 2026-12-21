// Grammars for every other file type. @codemirror/language-data only lists the
// languages; each grammar loads with its own dynamic import the first time a file of
// that type opens. The hand-picked languages in editorLsp.ts stay synchronous.

import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';

export function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** The grammar for this file name (extension or exact name, like Dockerfile), if any. */
export function grammarFor(path: string): LanguageDescription | null {
  return LanguageDescription.matchFilename(languages, basename(path));
}
