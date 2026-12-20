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
import { CLAUDE_INSTALLING_REMOTE, CLAUDE_NOT_FOUND } from './claudeCliCopy';

export {
  CLAUDE_INSTALLING,
  CLAUDE_INSTALLING_REMOTE,
  CLAUDE_NOT_FOUND,
} from './claudeCliCopy';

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

/** How long a remote start waits to learn whether Studio can install at all. */
const QUICK_ANSWER_MS = 2_000;

/**
 * For a start a phone is waiting on (its relay gives up after 30 s): a copy
 * found runs; with none, Studio is asked to install in the background and the
 * start fails at once saying to try again in a few minutes. Only an answer
 * inside `quickMs` is used here: an older Studio (unsupported) says where to
 * install, a quick failure says why, a quick success runs the new copy.
 */
export async function findOrStartClaudeInstall(
  projectPath: string | null,
  quickMs = QUICK_ANSWER_MS,
): Promise<{ path: string | null; failure?: string }> {
  const found = await detectClaudeCli(projectPath);
  if (found !== null) return { path: found };
  const asking = askStudioToInstallClaude();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const quick = await Promise.race([
    asking,
    new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        resolve(null);
      }, quickMs);
    }),
  ]);
  clearTimeout(timer);
  if (quick === null) {
    void asking.then((r) => {
      console.info('[claudeCli]', JSON.stringify({ backgroundInstall: r }));
    });
    return { path: null, failure: CLAUDE_INSTALLING_REMOTE };
  }
  if (quick.result === 'failed')
    return { path: null, failure: failedCopy(quick.message) };
  if (quick.result === 'unsupported')
    return { path: null, failure: CLAUDE_NOT_FOUND };
  const again = await detectClaudeCli(projectPath);
  return again !== null
    ? { path: again }
    : { path: null, failure: CLAUDE_NOT_FOUND };
}
