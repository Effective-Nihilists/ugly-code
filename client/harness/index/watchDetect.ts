// Which sessions are being written by something other than our own proxies.
// Inputs are plain data (ps output, transcript mtimes), so this is pure.

export const RECENT_WRITE_MS = 60_000;
const ID_RE = /^[0-9a-f-]{8,64}$/i;
const ID_FLAGS = new Set(['--resume', '--session-id', '-r']);
const ID_FLAG_PREFIXES = ['--resume=', '--session-id='];

function isClaudeToken(tok: string): boolean {
  return tok === 'claude' || tok.endsWith('/claude');
}

function idsInArgs(tokens: string[]): string[] {
  const ids: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    let val: string | undefined;
    if (ID_FLAGS.has(tok)) val = tokens[i + 1];
    else {
      const pre = ID_FLAG_PREFIXES.find((p) => tok.startsWith(p));
      if (pre) val = tok.slice(pre.length);
    }
    if (val !== undefined && ID_RE.test(val)) ids.push(val);
  }
  return ids;
}

/**
 * @param psOutput `ps -axo pid=,args=` output
 * @param recentlyWritten session id -> transcript mtime (ms)
 * @param live ids of our own running proxies; never watch_only
 */
export function findWatchedSessions(
  psOutput: string,
  recentlyWritten: Map<string, number>,
  live: Set<string>,
  now: number,
): Set<string> {
  const out = new Set<string>();
  for (const line of psOutput.split('\n')) {
    const tokens = line.trim().split(/\s+/).slice(1); // drop the pid
    if (!tokens.some(isClaudeToken)) continue;
    for (const id of idsInArgs(tokens)) out.add(id);
  }
  for (const [id, mtime] of recentlyWritten) {
    if (now - mtime <= RECENT_WRITE_MS) out.add(id);
  }
  for (const id of live) out.delete(id);
  return out;
}
