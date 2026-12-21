// "Open in terminal": stop our proxy task so only one writer owns the transcript,
// then open a terminal at the session's cwd running `<claude> --resume <id>` or
// `<codex> resume <id>` (spec ruling 13), with the CLI named by its full path
// (never a bare name on PATH).
import { native } from 'ugly-app/native';
import { isAbsoluteCliPath } from '../../../shared/harness/cliPath';
import type { HarnessKind } from '../../../shared/harness/types';
import { detectClaudeCli } from '../../studio/agent/claudeCliDetect';
import { isWindowsPath } from '../../studio/agent/claudeCliSpawn';
import { detectCodexCli } from '../../studio/agent/codexCliDetect';
import { findLiveCodexTask, proxyTaskId } from '../proxy/proxyClient';

/** `stopped`: our proxy task is already gone, so the page must leave live mode. */
export type TerminalResult =
  | { ok: true }
  | { ok: false; stopped: boolean; command: string; reason: string };

/**
 * The resume command for `bin`, a full path: single-quoted for a POSIX shell,
 * `& '<path>'` for PowerShell. Without a path, the bare form to show only.
 * Claude resumes with `--resume <id>`, Codex with `resume <id>`.
 */
export function resumeCommand(
  sessionId: string,
  bin: string | null,
  harness: HarnessKind = 'claude',
): string {
  const resume =
    harness === 'codex' ? `resume ${sessionId}` : `--resume ${sessionId}`;
  if (bin === null) return `${harness} ${resume}`;
  const quoted = `'${bin.replaceAll("'", isWindowsPath(bin) ? "''" : "'\\''")}'`;
  return `${isWindowsPath(bin) ? '& ' : ''}${quoted} ${resume}`;
}

/** The task to stop: a new Codex session's proxy may still run under the page id it started with. */
async function liveTaskId(
  harness: HarnessKind,
  sessionId: string,
): Promise<string> {
  const canonical = proxyTaskId(harness, sessionId);
  if (harness !== 'codex') return canonical;
  try {
    return (await findLiveCodexTask(sessionId)) ?? canonical;
  } catch (e) {
    console.warn('open in terminal: could not look for the Codex task', e);
    return canonical;
  }
}

const CLI_NAME: Record<HarnessKind, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
};

export async function openInTerminal(
  sessionId: string,
  cwd: string,
  harness: HarnessKind = 'claude',
  detect: (cwd: string) => Promise<string | null> = harness === 'codex'
    ? () => detectCodexCli()
    : detectClaudeCli,
): Promise<TerminalResult> {
  const terminal = native.terminal as typeof native.terminal | undefined;
  const task = native.task as typeof native.task | undefined;
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- facades are absent on non-desktop hosts
  if (terminal?.open === undefined || task?.stop === undefined) {
    return {
      ok: false,
      stopped: false,
      command: resumeCommand(sessionId, null, harness),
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
  const command = resumeCommand(sessionId, bin, harness);
  if (bin === null) {
    return {
      ok: false,
      stopped: false,
      command,
      reason: `${CLI_NAME[harness]} was not found on this computer. Once it is installed, run:`,
    };
  }
  let stopped = false;
  try {
    await task.stop(await liveTaskId(harness, sessionId));
    stopped = true;
    const t = await terminal.open({ cwd, title: harness });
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
