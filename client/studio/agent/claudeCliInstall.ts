/**
 * Find Claude Code for a session, asking Ugly Studio to install it when the
 * page finds no copy at all. Studio installs with the official installer
 * (cli.ensure); an older Studio without that channel, or any bridge
 * rejection, reads as 'unsupported' and the user is told where to install.
 * After 'installed' or 'present' the page detects again and runs that copy.
 */

import { native } from 'ugly-app/native';
import { z } from 'zod';
import { detectClaudeCli } from './claudeCliDetect';
import { CLAUDE_NOT_FOUND } from './claudeCliCopy';

export { CLAUDE_INSTALLING, CLAUDE_NOT_FOUND } from './claudeCliCopy';

export type InstallAsk = 'installed' | 'present' | 'failed' | 'unsupported';

/** Studio's `cli.ensure` answer; checked, since it crosses the bridge. */
const EnsureAnswer = z.object({
  status: z.enum(['present', 'installed', 'failed']),
  path: z.string().nullable().optional(),
  version: z.string().nullable().optional(),
  message: z.string().optional(),
});

/** Ask Studio to install Claude Code. Never throws. */
export async function askStudioToInstallClaude(): Promise<{
  result: InstallAsk;
  message?: string;
}> {
  let raw: unknown;
  try {
    raw = await native.cli.ensure({ cli: 'claude' });
  } catch {
    return { result: 'unsupported' };
  }
  const r = EnsureAnswer.safeParse(raw);
  if (!r.success) {
    console.error(
      '[claudeCli] cli.ensure answered an unexpected shape',
      r.error.message,
    );
    return { result: 'unsupported' };
  }
  return r.data.message === undefined
    ? { result: r.data.status }
    : { result: r.data.status, message: r.data.message };
}

function failedCopy(message: string | undefined): string {
  const why = (message ?? '').trim().replace(/\.+$/, '') || 'no reason given';
  return `Ugly Studio could not install Claude Code: ${why}. Try Install in Ugly Studio Settings, Coding CLIs.`;
}

/**
 * The Claude Code CLI a session should run. Studio is asked to install only
 * when detection finds no copy; `onInstalling` fires just before it is asked.
 * `failure` is the copy to show when there is still none.
 */
export async function findOrInstallClaudeCli(
  projectPath: string | null,
  onInstalling?: () => void,
): Promise<{ path: string | null; failure?: string }> {
  const found = await detectClaudeCli(projectPath);
  if (found !== null) return { path: found };
  onInstalling?.();
  const ask = await askStudioToInstallClaude();
  if (ask.result === 'failed')
    return { path: null, failure: failedCopy(ask.message) };
  if (ask.result === 'unsupported')
    return { path: null, failure: CLAUDE_NOT_FOUND };
  const again = await detectClaudeCli(projectPath);
  return again !== null
    ? { path: again }
    : { path: null, failure: CLAUDE_NOT_FOUND };
}
