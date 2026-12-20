/**
 * Find the Codex CLI a session runs (spec ruling 15). Ugly Studio is the only
 * source: `cli.status({ cli: 'codex' })` names its path, and when it names none
 * `cli.ensure({ cli: 'codex' })` installs it. The page never probes, never
 * looks on PATH and never launches a bare name: only an absolute path Studio
 * reported is returned (isAbsoluteCliPath), else null.
 */

import { native } from 'ugly-app/native';
import { z } from 'zod';
import { isAbsoluteCliPath } from '../../../shared/harness/cliPath';
import { CODEX_NOT_FOUND, codexInstallFailed } from './codexCliCopy';

export { CODEX_INSTALLING, CODEX_NOT_FOUND } from './codexCliCopy';

/** Studio's `cli.status` answer; checked, since it crosses the bridge. */
const StatusAnswer = z.object({ path: z.string().nullable() });

/** Studio's `cli.ensure` answer; checked, since it crosses the bridge. */
const EnsureAnswer = z.object({
  status: z.enum(['present', 'installed', 'failed']),
  path: z.string().nullable().optional(),
  message: z.string().optional(),
});

function absolute(path: string | null | undefined): string | null {
  if (path == null || path === '') return null;
  if (isAbsoluteCliPath(path)) return path;
  console.warn('[codexCli]', JSON.stringify({ rejected: path }));
  return null;
}

/** The Codex CLI Studio knows of, by its absolute path; null when none, or on an older Studio. */
export async function detectCodexCli(): Promise<string | null> {
  let raw: unknown;
  try {
    raw = await native.cli.status({ cli: 'codex' });
  } catch {
    return null;
  }
  const r = StatusAnswer.safeParse(raw);
  if (!r.success) {
    console.error(
      '[codexCli] cli.status answered an unexpected shape',
      r.error.message,
    );
    return null;
  }
  return absolute(r.data.path);
}

/**
 * The Codex CLI a session should run. Studio is asked to install it only when
 * it names none; `onInstalling` fires just before it is asked. `failure` is
 * the copy to show when there is still none.
 */
export async function findOrInstallCodexCli(
  onInstalling?: () => void,
): Promise<{ path: string | null; failure?: string }> {
  const found = await detectCodexCli();
  if (found !== null) return { path: found };
  onInstalling?.();
  let raw: unknown;
  try {
    raw = await native.cli.ensure({ cli: 'codex' });
  } catch {
    // An older Studio without the channel, or a host that refuses it.
    return { path: null, failure: CODEX_NOT_FOUND };
  }
  const r = EnsureAnswer.safeParse(raw);
  if (!r.success) {
    console.error(
      '[codexCli] cli.ensure answered an unexpected shape',
      r.error.message,
    );
    return { path: null, failure: CODEX_NOT_FOUND };
  }
  if (r.data.status === 'failed')
    return { path: null, failure: codexInstallFailed(r.data.message) };
  const path = absolute(r.data.path) ?? (await detectCodexCli());
  return path !== null ? { path } : { path: null, failure: CODEX_NOT_FOUND };
}
