// Reads one file for the Code view (desktop page) and for a phone (harness-index
// task): the same containment, size and binary rules in both. The file system is
// injected, so both callers and the tests share this one implementation.
import { native } from 'ugly-app/native';
import { resolveInside } from './containment';
import { decodeFile } from './textDecode';

export const MAX_CODE_FILE_BYTES = 2 * 1024 * 1024;

export interface CodeFs {
  realpath(p: string): Promise<string>;
  stat(p: string): Promise<{ isFile: boolean; size: number; mtimeMs: number }>;
  readFileBytes(p: string): Promise<Uint8Array>;
  readdir(p: string): Promise<{ name: string; isDirectory: boolean }[]>;
}

export type CodeFileResult =
  | {
      kind: 'text';
      text: string;
      mtime: number;
      editable: boolean;
      truncated?: true;
    }
  | { kind: 'blocked'; reason: 'binary' | 'large' | 'unreadable' | 'outside' };

/** CodeFs over UglyNative (works on the page and inside a task). */
export const nativeCodeFs: CodeFs = {
  realpath: (p) => native.fs.realpath(p),
  stat: (p) => native.fs.stat(p),
  readFileBytes: (p) => native.fs.readFileBytes(p),
  readdir: (p) => native.fs.readdir(p),
};

export async function readCodeFile(
  fs: CodeFs,
  path: string,
  cwd: string,
): Promise<CodeFileResult> {
  try {
    // A link that resolves outside the project is never read.
    if ((await resolveInside(path, cwd, (p) => fs.realpath(p))) === null)
      return { kind: 'blocked', reason: 'outside' };
    const st = await fs.stat(path);
    if (!st.isFile) return { kind: 'blocked', reason: 'unreadable' };
    if (st.size > MAX_CODE_FILE_BYTES)
      return { kind: 'blocked', reason: 'large' };
    const bytes = await fs.readFileBytes(path);
    if (bytes.includes(0)) return { kind: 'blocked', reason: 'binary' };
    const d = decodeFile(bytes);
    return {
      kind: 'text',
      text: d.text,
      mtime: st.mtimeMs,
      editable: d.editable,
    };
  } catch {
    return { kind: 'blocked', reason: 'unreadable' };
  }
}

/**
 * Reads a file for viewing only, wherever it is: a go-to-definition target outside the
 * session folder (a TypeScript lib, a dependency) or the references list. Same size and
 * binary rules; never editable.
 */
export async function readViewOnlyFile(
  fs: CodeFs,
  path: string,
): Promise<CodeFileResult> {
  try {
    const st = await fs.stat(path);
    if (!st.isFile) return { kind: 'blocked', reason: 'unreadable' };
    if (st.size > MAX_CODE_FILE_BYTES)
      return { kind: 'blocked', reason: 'large' };
    const bytes = await fs.readFileBytes(path);
    if (bytes.includes(0)) return { kind: 'blocked', reason: 'binary' };
    return {
      kind: 'text',
      text: decodeFile(bytes).text,
      mtime: st.mtimeMs,
      editable: false,
    };
  } catch {
    return { kind: 'blocked', reason: 'unreadable' };
  }
}
