// Which sessions are being written by something other than our own proxies.
// Inputs are plain data (ps output, process cwds, transcript mtimes), so this is pure.
// ps output is `ps -axo pid=,ppid=,args=`.

export const RECENT_WRITE_MS = 60_000;
const ID_RE = /^[0-9a-f-]{8,64}$/i;
const ID_FLAGS = new Set(['--resume', '--session-id', '-r']);
const ID_FLAG_PREFIXES = ['--resume=', '--session-id='];

export interface ClaudeProc {
  pid: number;
  ppid: number;
  /** Session ids named on the command line (--resume, --session-id, -r). */
  ids: string[];
  /** claude is the command itself (or `node .../claude`), not just an argument like `grep claude`. */
  isCommand: boolean;
  /** Driven by an Agent SDK host (`--input-format stream-json`), not a person at a terminal. */
  sdk: boolean;
  /** `-c` / `--continue`: picks up the folder's latest session. */
  continues: boolean;
}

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

/** Every claude CLI process in `ps -axo pid=,ppid=,args=` output. */
export function claudeProcesses(psOutput: string): ClaudeProc[] {
  const out: ClaudeProc[] = [];
  for (const line of psOutput.split('\n')) {
    const [pidS, ppidS, ...tokens] = line.trim().split(/\s+/);
    const pid = Number(pidS);
    const ppid = Number(ppidS);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue;
    if (!tokens.some(isClaudeToken)) continue;
    const isCommand = isClaudeToken(tokens[0]) || (/(^|\/)node$/.test(tokens[0]) && tokens.length > 1 && isClaudeToken(tokens[1]));
    const sdk = tokens.some((t, i) => (t === '--input-format' && tokens[i + 1] === 'stream-json') || t === '--input-format=stream-json');
    const continues = tokens.includes('-c') || tokens.includes('--continue');
    out.push({ pid, ppid, ids: idsInArgs(tokens), isCommand, sdk, continues });
  }
  return out;
}

export type WatchReason = 'terminal' | 'maybe_terminal';

/**
 * @param psOutput `ps -axo pid=,ppid=,args=` output
 * @param recentlyWritten session id -> transcript mtime (ms)
 * @param live ids of our own running proxies; never watched
 * @param idleCwds cwd of each claude process that names no session id (plain
 *   `claude`, `claude -c`, the `-r` picker): any session in that folder may be it
 * @param sessionCwds session id -> its cwd
 */
export function findWatchedSessions(
  psOutput: string,
  recentlyWritten: Map<string, number>,
  live: Set<string>,
  now: number,
  idleCwds = new Set<string>(),
  sessionCwds = new Map<string, string>(),
): Map<string, WatchReason> {
  const out = new Map<string, WatchReason>();
  for (const p of claudeProcesses(psOutput)) for (const id of p.ids) out.set(id, 'terminal');
  for (const [id, mtime] of recentlyWritten) {
    if (now - mtime <= RECENT_WRITE_MS) out.set(id, 'terminal');
  }
  for (const [id, cwd] of sessionCwds) {
    if (!out.has(id) && idleCwds.has(cwd)) out.set(id, 'maybe_terminal');
  }
  for (const id of live) out.delete(id);
  return out;
}

/**
 * Pids of claude processes that name no session id; their cwd decides "maybe in a
 * terminal". An SDK host (an IDE extension) without an id or --continue is writing
 * a brand-new session, not one of the listed ones, so it does not count.
 */
export function pidsWithoutSessionId(psOutput: string): number[] {
  return claudeProcesses(psOutput)
    .filter((p) => p.ids.length === 0 && p.isCommand && (!p.sdk || p.continues))
    .map((p) => p.pid);
}

/** Parse `lsof -a -d cwd -p <pids> -Fn` output: the cwd of each listed process. */
export function parseLsofCwds(out: string): Set<string> {
  const cwds = new Set<string>();
  for (const line of out.split('\n')) if (line.startsWith('n/')) cwds.add(line.slice(1));
  return cwds;
}

/**
 * True when a claude process other than our own SDK child (a descendant of
 * `ourPid`) has `sessionId` on its command line, e.g. `claude --resume <id>` in a terminal.
 * SDK-driven processes (stream-json input) never count: belt and braces in case
 * our child is not reported as our descendant.
 */
export function otherWritersOf(psOutput: string, sessionId: string, ourPid: number): boolean {
  const parent = new Map<number, number>();
  for (const line of psOutput.split('\n')) {
    const [pidS, ppidS] = line.trim().split(/\s+/);
    const pid = Number(pidS);
    const ppid = Number(ppidS);
    if (Number.isInteger(pid) && Number.isInteger(ppid)) parent.set(pid, ppid);
  }
  const ours = (pid: number): boolean => {
    for (let cur = pid, i = 0; i < 64 && cur > 1; i++) {
      if (cur === ourPid) return true;
      cur = parent.get(cur) ?? 0;
    }
    return false;
  };
  return claudeProcesses(psOutput).some((p) => p.ids.includes(sessionId) && !p.sdk && !ours(p.pid));
}
