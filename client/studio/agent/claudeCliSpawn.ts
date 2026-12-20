// How the Claude CLI chat runner starts the binary. Ugly Studio's permission
// gate runs only named tools (bash, git, node, ...), never a binary by its
// absolute path, so on macOS and Linux the path goes to bash as an argument.

/** A drive letter or a backslash: a Windows path (no bash to run it through). */
export function isWindowsPath(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p) || p.includes('\\');
}

/**
 * Arguments for `bash` that run `bin args...` verbatim (no shell parsing of
 * args). `bin` must be a full path: bash would look a bare "$0" up on PATH.
 */
export function viaBash(bin: string, args: readonly string[]): string[] {
  if (!bin.startsWith('/'))
    throw new Error(`Claude Code must be run by its full path, not "${bin}"`);
  return ['-c', '"$0" "$@"', bin, ...args];
}
