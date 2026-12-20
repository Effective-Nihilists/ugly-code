/**
 * Detect the local Claude Code CLI over the native bridge: the newest version
 * installed (claudeCliPick has the rule). The web app can't run `which`, so we
 * spawn a login shell for PATH and $HOME. Cached for the session. Returns the
 * absolute binary path, or null when unavailable (no native bridge / not installed).
 *
 * Ugly Studio's permission gate runs only named tools (bash, git, node, ...):
 * spawning `/opt/homebrew/bin/claude --version` straight from the page is
 * refused there ("not a bundled tool"). So versions are asked through `bash`,
 * and read from where each install lives (native installer versions, editor
 * extension folders, the ~/.local/bin/claude link target) without running it.
 */

import { native } from 'ugly-app/native';
import {
  chooseCli,
  cliCandidates,
  cliListingDirs,
  parseCliVersion,
  versionFromPath,
  type CliFound,
  type CliSeen,
} from './claudeCliPick';

let cached: string | null | undefined;
let inflight: Promise<string | null> | null = null;

function homeFromPath(p: string | null): string | null {
  if (!p) return null;
  const m = /^(\/Users\/[^/]+|\/home\/[^/]+|\/root)/.exec(p);
  return m ? m[1] : null;
}

/** A probe that never answers (a hung binary) must not stall every session. */
const PROBE_TIMEOUT_MS = 15_000;

/** Run a command to completion, returning trimmed stdout (or '' on any failure). */
function runCapture(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve('');
    }, PROBE_TIMEOUT_MS);
    const done = (v: string) => {
      clearTimeout(timer);
      resolve(v);
    };
    try {
      let out = '';
      const proc = native.process.spawn(cmd, args);
      proc.onStdout((c) => (out += c));
      proc.onError(() => {
        done('');
      });
      proc.onExit(() => {
        done(out.trim());
      });
    } catch {
      done('');
    }
  });
}

/** Ask each path for `--version` in ONE login shell; path → version. */
const PROBE_SCRIPT =
  'for p in "$@"; do [ -x "$p" ] && printf \'%s\\t%s\\n\' "$p" "$("$p" --version 2>/dev/null | head -n 1)"; done; true';

async function probeVersions(
  paths: readonly string[],
): Promise<Map<string, string>> {
  const got = new Map<string, string>();
  if (paths.length === 0) return got;
  const out = await runCapture('bash', [
    '-lc',
    PROBE_SCRIPT,
    'claude-probe',
    ...paths,
  ]);
  for (const line of out.split('\n')) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const v = parseCliVersion(line.slice(tab + 1));
    if (v !== null) got.set(line.slice(0, tab), v);
  }
  if (got.size > 0) return got;
  // No bash (or it answered nothing): a host that lets the page run the binary.
  await Promise.all(
    paths.map(async (p) => {
      const v = parseCliVersion(await runCapture(p, ['--version']));
      if (v !== null) got.set(p, v);
    }),
  );
  return got;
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

/** Where `path` really is (its link target), or null when it isn't there. */
async function resolveFile(path: string): Promise<string | null> {
  let real = path;
  try {
    real = await native.fs.realpath(path);
  } catch {
    // A bridge without realpath: the path itself, if it is there.
  }
  try {
    return (await native.fs.stat(real)).isFile ? real : null;
  } catch {
    return null;
  }
}

/**
 * The newest Claude Code CLI on this computer (see claudeCliPick for why the
 * newest and not the first found). Looks in the well-known install paths, the
 * native installer's versions, editor extensions that bundle it, and the login
 * shell's PATH; reads each one's version from its path and from `--version`.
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
      'PATH="$HOME/.local/bin:$PATH:/opt/homebrew/bin:/usr/local/bin" command -v claude';
    const onPath =
      (await runCapture('bash', ['-lc', lookup])).split('\n')[0] ?? '';
    const paths = [
      ...new Set([
        ...cliCandidates(home, listing),
        ...(onPath.startsWith('/') ? [onPath] : []),
      ]),
    ];
    const real = await Promise.all(paths.map(resolveFile));
    // Where an install lives names its version for most copies; run only the rest.
    const named = paths.map((path, i) => {
      const r = real[i] ?? null;
      return versionFromPath(path) ?? (r === null ? null : versionFromPath(r));
    });
    const probed = await probeVersions(
      paths.filter((_, i) => real[i] !== null && named[i] === null),
    );
    const seen: CliSeen[] = paths.map((path, i) => ({
      path,
      exists: real[i] !== null,
      version: probed.get(path) ?? named[i] ?? null,
    }));
    const choice = chooseCli(seen);
    cachedInfo =
      choice?.version != null
        ? { path: choice.path, version: choice.version }
        : null;
    cached = choice?.path ?? null;
    console.info(
      '[claudeCli]',
      JSON.stringify({
        chosen: cached,
        version: choice?.version ?? null,
        why: choice?.why ?? 'no Claude Code CLI found',
        probed: probed.size,
        found: seen
          .filter((s) => s.exists)
          .map((s) => `${s.path}@${s.version ?? '?'}`),
      }),
    );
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
