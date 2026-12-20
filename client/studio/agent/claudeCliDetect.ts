/**
 * Detect the local Claude Code CLI over the native bridge: the newest version
 * installed (claudeCliPick has the rule). The web app can't run `which`, so we
 * spawn a login shell for PATH and $HOME. Cached for the session. Returns the
 * absolute binary path, or null when unavailable (no native bridge / not installed).
 */

import { native } from 'ugly-app/native';
import {
  cliCandidates,
  cliListingDirs,
  parseCliVersion,
  pickNewestCli,
  type CliFound,
} from './claudeCliPick';

let cached: string | null | undefined;
let inflight: Promise<string | null> | null = null;

function homeFromPath(p: string | null): string | null {
  if (!p) return null;
  const m = /^(\/Users\/[^/]+|\/home\/[^/]+|\/root)/.exec(p);
  return m ? m[1] : null;
}

/** Run a command to completion, returning trimmed stdout (or '' on any failure). */
function runCapture(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    try {
      let out = '';
      const proc = native.process.spawn(cmd, args);
      proc.onStdout((c) => (out += c));
      proc.onError(() => {
        resolve('');
      });
      proc.onExit(() => {
        resolve(out.trim());
      });
    } catch {
      resolve('');
    }
  });
}

/** The CLI found last: its path and version (null until detectClaudeCli resolves). */
let cachedInfo: CliFound | null = null;

async function listNames(dir: string): Promise<string[]> {
  try {
    return (await native.fs.readdir(dir)).map((d) => d.name);
  } catch {
    return [];
  }
}

/**
 * The newest Claude Code CLI on this computer (see claudeCliPick for why the
 * newest and not the first found). Looks in the well-known install paths, the
 * native installer's versions, editor extensions that bundle it, and the login
 * shell's PATH; asks each for its version.
 */
export async function detectClaudeCli(
  projectPath: string | null,
): Promise<string | null> {
  if (cached !== undefined) return cached;
  if (inflight) return inflight;
  inflight = (async () => {
    // $HOME from the project path, else from a login shell (a Finder-launched
    // app may hand spawned processes a minimal environment, but HOME is set).
    const home =
      homeFromPath(projectPath) ??
      homeFromPath(
        (await runCapture('bash', ['-lc', 'printf %s "$HOME"'])) || null,
      );
    const listing: Record<string, string[]> = {};
    if (home !== null)
      await Promise.all(
        cliListingDirs(home).map(async (d) => {
          listing[d] = await listNames(d);
        }),
      );
    const lookup =
      'PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH" command -v claude';
    const onPath =
      (await runCapture('bash', ['-lc', lookup])).split('\n')[0] ?? '';
    const paths = [
      ...new Set([
        ...cliCandidates(home, listing),
        ...(onPath.startsWith('/') ? [onPath] : []),
      ]),
    ];
    const found = await Promise.all(
      paths.map(async (path) => ({
        path,
        version: parseCliVersion(await runCapture(path, ['--version'])),
      })),
    );
    cachedInfo = pickNewestCli(found);
    if (cachedInfo !== null) {
      cached = cachedInfo.path;
      return cached;
    }
    // No CLI answered --version (a host that cannot spawn it): the first one
    // that exists, as before; its version stays unknown.
    cached = null;
    for (const path of paths) {
      try {
        if ((await native.fs.stat(path)).isFile) {
          cached = path;
          break;
        }
      } catch {
        /* not there */
      }
    }
    return cached;
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

/** Synchronous cached read for render paths (null until detectClaudeCli resolves). */
export function claudeCliPathCached(): string | null {
  return cached ?? null;
}

/** Path and version of the CLI sessions run (null until detectClaudeCli resolves). */
export function claudeCliInfoCached(): CliFound | null {
  return cachedInfo;
}
