/**
 * A full path the Claude Code CLI can be launched by: POSIX `/...`, Windows
 * `X:\...` or a UNC `\\host\...`. A bare name (resolved through PATH), a
 * relative path or a win32 .cmd/.bat shim (Node cannot spawn one without a
 * shell) is not: every launch runs a full path.
 */
export function isAbsoluteCliPath(p: string): boolean {
  if (/\.(?:cmd|bat)$/i.test(p)) return false;
  return p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\');
}
