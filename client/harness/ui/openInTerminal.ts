// "Open in terminal": stop our proxy task so only one writer owns the transcript,
// then open a terminal at the session's cwd running `claude --resume <id>`.
import { native } from 'ugly-app/native';
import { proxyTaskId } from '../proxy/proxyClient';

export type TerminalResult = { ok: true } | { ok: false; command: string; reason: string };

export function resumeCommand(sessionId: string): string {
  return `claude --resume ${sessionId}`;
}

export async function openInTerminal(sessionId: string, cwd: string): Promise<TerminalResult> {
  const command = resumeCommand(sessionId);
  const terminal = native.terminal as typeof native.terminal | undefined;
  const task = native.task as typeof native.task | undefined;
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- facades are absent on non-desktop hosts
  if (terminal?.open === undefined || task?.stop === undefined) {
    return { ok: false, command, reason: 'Terminals are not available here. Run this in a terminal:' };
  }
  try {
    await task.stop(proxyTaskId('claude', sessionId));
    const t = await terminal.open({ cwd, title: 'claude' });
    await terminal.write(t.id, `${command}\r`);
    return { ok: true };
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return { ok: false, command, reason: `Could not open a terminal (${why}). Run this in one:` };
  }
}
