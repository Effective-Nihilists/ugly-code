// "Open in terminal": stop our proxy task so only one writer owns the transcript,
// then open a terminal at the session's cwd running `<claude> --resume <id>`,
// with Claude Code named by its full path (never a bare `claude` on PATH).
import { native } from 'ugly-app/native';
import { isAbsoluteCliPath } from '../../../shared/harness/cliPath';
import { detectClaudeCli } from '../../studio/agent/claudeCliDetect';
import { isWindowsPath } from '../../studio/agent/claudeCliSpawn';
import { proxyTaskId } from '../proxy/proxyClient';

/** `stopped`: our proxy task is already gone, so the page must leave live mode. */
export type TerminalResult =
  | { ok: true }
  | { ok: false; stopped: boolean; command: string; reason: string };

/**
 * The resume command for `bin`, a full path: single-quoted for a POSIX shell,
 * `& '<path>'` for PowerShell. Without a path, the bare form to show only.
 */
export function resumeCommand(sessionId: string, bin: string | null): string {
  if (bin === null) return `claude --resume ${sessionId}`;
  const quoted = `'${bin.replaceAll("'", isWindowsPath(bin) ? "''" : "'\\''")}'`;
  return `${isWindowsPath(bin) ? '& ' : ''}${quoted} --resume ${sessionId}`;
}

export async function openInTerminal(
  sessionId: string,
  cwd: string,
  detect: (cwd: string) => Promise<string | null> = detectClaudeCli,
): Promise<TerminalResult> {
  const terminal = native.terminal as typeof native.terminal | undefined;
  const task = native.task as typeof native.task | undefined;
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- facades are absent on non-desktop hosts
  if (terminal?.open === undefined || task?.stop === undefined) {
    return {
      ok: false,
      stopped: false,
      command: resumeCommand(sessionId, null),
      reason: 'Terminals are not available here. Run this in a terminal:',
    };
  }
  let bin: string | null;
  try {
    bin = await detect(cwd);
  } catch {
    bin = null;
  }
  if (bin !== null && !isAbsoluteCliPath(bin)) bin = null;
  const command = resumeCommand(sessionId, bin);
  if (bin === null) {
    return {
      ok: false,
      stopped: false,
      command,
      reason: 'Claude Code was not found on this computer. Once it is installed, run:',
    };
  }
  let stopped = false;
  try {
    await task.stop(proxyTaskId('claude', sessionId));
    stopped = true;
    const t = await terminal.open({ cwd, title: 'claude' });
    await terminal.write(t.id, `${command}\r`);
    return { ok: true };
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      stopped,
      command,
      reason: `Could not open a terminal (${why}). Run this in one:`,
    };
  }
}
