// What a phone computer card says about the computer: a pill, how loud it is
// (`needs` is the amber "this needs you" tone, used only for the two sign-in
// states) and an optional hint on what to do.
import type { RemoteComputer } from '../../../shared/harness/remote';

export interface ComputerStatusText {
  pill: string;
  tone: 'ok' | 'needs' | 'muted';
  hint?: string;
}

export function computerStatusText(
  c: RemoteComputer,
  formatTime: (ms: number) => string,
): ComputerStatusText {
  switch (c.reason) {
    case 'asleep':
      return {
        pill: 'Asleep',
        tone: 'muted',
        hint: 'Wake the Mac, or turn off sleep in the Always available checklist.',
      };
    case 'signed_out':
      return {
        pill: 'Signed out of ugly.bot',
        tone: 'needs',
        hint: 'Open Ugly Studio on your Mac and sign in to code.ugly.bot.',
      };
    case 'claude_signin':
      return {
        pill: 'Claude needs sign-in',
        tone: 'needs',
        hint: 'On your Mac, run claude and sign in.',
      };
    case 'restarting':
      return { pill: 'Restarting', tone: 'muted' };
    case 'quit':
      return { pill: 'Ugly Studio was quit', tone: 'muted' };
    case 'off':
      return {
        pill: 'Phone access is off',
        tone: 'muted',
        hint: 'Turn on Phone access in ugly-code on your Mac.',
      };
    case undefined:
      break;
  }
  if (c.status === 'online') return { pill: 'Online', tone: 'ok' };
  return {
    pill: `Offline since ${formatTime(c.lastSeen)}`,
    tone: 'muted',
    hint: 'If your Mac is on, open Ugly Studio there.',
  };
}
