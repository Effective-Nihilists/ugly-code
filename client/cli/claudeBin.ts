// The Claude Code CLI the eval judge runs, by its full path. A bare `claude`
// would be whatever PATH happens to hold; the login shell's answer (with the
// native installer's ~/.local/bin first, as the page searches) is made a full
// path once and reused.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isAbsoluteCliPath } from '../../shared/harness/cliPath';

export type LookupRunner = (cmd: string, args: string[]) => Promise<string>;

const execFileP = promisify(execFile);

const defaultRun: LookupRunner = async (cmd, args) =>
  (await execFileP(cmd, args, { timeout: 15_000 })).stdout;

/** Login-shell lookup, ~/.local/bin first; prints the path (or an alias/function name). */
export const CLAUDE_LOOKUP =
  'PATH="$HOME/.local/bin:$PATH:/opt/homebrew/bin:/usr/local/bin" command -v claude';

let cached: Promise<string> | null = null;

/**
 * Full path of the Claude Code CLI: UGLY_CLAUDE_BIN when it is one, else the
 * login shell's `command -v claude` when that is one. Throws when neither is.
 */
export async function claudeBinPath(
  env: NodeJS.ProcessEnv = process.env,
  run: LookupRunner = defaultRun,
): Promise<string> {
  const override = env.UGLY_CLAUDE_BIN;
  if (override) {
    if (!isAbsoluteCliPath(override))
      throw new Error(`UGLY_CLAUDE_BIN must be a full path, not "${override}"`);
    return override;
  }
  let out = '';
  try {
    out = await run('/bin/bash', ['-lc', CLAUDE_LOOKUP]);
  } catch {
    out = '';
  }
  const found = out.trim().split('\n')[0] ?? '';
  if (!isAbsoluteCliPath(found))
    throw new Error(
      'Claude Code was not found by full path (set UGLY_CLAUDE_BIN to its full path).',
    );
  return found;
}

/** claudeBinPath for this process, looked up once (a failure is retried next call). */
export function cachedClaudeBinPath(): Promise<string> {
  cached ??= claudeBinPath().catch((e: unknown) => {
    cached = null;
    throw e;
  });
  return cached;
}
