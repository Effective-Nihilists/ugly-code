/**
 * Detect the local Claude Code CLI. Ugly Studio knows best (it scans, installs
 * and updates the CLIs itself), so the page asks it first over `cli.status`
 * and, when it names a path, probes nothing. Only an older Studio without that
 * channel (or a host that rejects it), or a Studio that found none, makes the
 * page look for itself: the native installer's launcher, else the newest
 * version installed (claudeCliPick has the rule). Re-detects on every call so
 * a session started after an update runs the new copy. Returns the absolute
 * binary path, or null when unavailable (no native bridge / not installed).
 *
 * Fallback notes. Ugly Studio's permission gate runs only named tools (bash,
 * git, node, ...): spawning `/opt/homebrew/bin/claude --version` straight
 * from the page is refused there ("not a bundled tool"). So on macOS and Linux
 * versions are asked through `bash`, and read from where each install lives
 * (native installer versions, editor extension folders, the ~/.local/bin/claude
 * link target) without running it. Windows usually has no bash, so there the
 * page spawns nothing and reads versions from folder names only.
 */

import { native } from 'ugly-app/native';
import { z } from 'zod';
import {
  chooseCli,
  cliCandidates,
  cliListingDirs,
  compareVersions,
  isAbsoluteCliPath,
  isNativeLauncher,
  parseCliVersion,
  versionFromPath,
  type CliFound,
  type CliPlatform,
  type CliSeen,
  under,
} from './claudeCliPick';

/** The last answer (undefined until detectClaudeCli first resolves). */
let cached: string | null | undefined;
/** The CLI found last: its path and version (null until detectClaudeCli resolves). */
let cachedInfo: CliFound | null = null;
let inflight: Promise<string | null> | null = null;

/** HOME from a project path: /Users/x, /home/x, /root, C:\Users\x. */
function homeFromProjectPath(p: string | null): string | null {
  if (!p) return null;
  const m =
    /^(\/Users\/[^/]+|\/home\/[^/]+|\/root)(?:\/|$)/.exec(p) ??
    /^([A-Za-z]:[\\/]Users[\\/][^\\/]+)/i.exec(p);
  return m ? m[1] : null;
}

/** A drive letter or a backslash: a Windows path. */
function looksWindows(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p) || p.includes('\\');
}

/**
 * After Studio's answer: HOME's shape (a drive letter or backslash is Windows;
 * a POSIX path is not), then navigator.platform, then a guess.
 */
function platformFromHome(
  home: string | null,
  nav: CliPlatform | null,
  windowsHint: boolean,
): CliPlatform {
  if (home !== null && looksWindows(home)) return 'win32';
  const posixGuess = home?.startsWith('/Users/') ? 'darwin' : 'linux';
  if (home?.startsWith('/'))
    return nav === 'win32' ? posixGuess : (nav ?? posixGuess);
  return nav ?? (windowsHint ? 'win32' : posixGuess);
}

function asPlatform(p: string | undefined): CliPlatform | null {
  return p === 'darwin' || p === 'linux' || p === 'win32' ? p : null;
}

/** The page's own guess at the OS (navigator.platform: MacIntel, Win32, Linux x86_64). */
function navigatorPlatform(): CliPlatform | null {
  // Deprecated but still set in Electron and every browser; userAgentData is
  // Chromium-only and untyped here. Only a last-resort hint.
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  const p = typeof navigator === 'undefined' ? '' : navigator.platform;
  if (/^win/i.test(p)) return 'win32';
  if (/mac/i.test(p)) return 'darwin';
  if (/linux/i.test(p)) return 'linux';
  return null;
}

/** Studio's `cli.status` answer; checked, since it crosses the bridge. */
const StudioStatus = z.object({
  home: z.string(),
  platform: z.string(),
  path: z.string().nullable(),
  version: z.string().nullable(),
  managed: z.boolean(),
});
type StudioStatus = z.infer<typeof StudioStatus>;

/** Studio's view of Claude Code; null on an older Studio (NativeUnavailable) or any rejection. */
async function askStudio(): Promise<StudioStatus | null> {
  let raw: unknown;
  try {
    raw = await native.cli.status({ cli: 'claude' });
  } catch {
    return null;
  }
  const r = StudioStatus.safeParse(raw);
  if (!r.success) {
    console.error(
      '[claudeCli] cli.status answered an unexpected shape',
      r.error.message,
    );
    return null;
  }
  return r.data;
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

function remember(
  path: string | null,
  version: string | null,
  log: Record<string, unknown>,
): string | null {
  // Every launch runs a full path: never hand out a bare or relative name.
  if (path !== null && !isAbsoluteCliPath(path)) {
    log = { ...log, rejected: path };
    path = null;
    version = null;
  }
  cached = path;
  cachedInfo = path !== null && version !== null ? { path, version } : null;
  console.info(
    '[claudeCli]',
    JSON.stringify({ chosen: path, version, ...log }),
  );
  return path;
}

/**
 * The page's own search: the well-known install paths, the native installer's
 * versions, editor extensions that bundle it, and (macOS/Linux, only when
 * Studio did not answer) the login shell's PATH. `studio` is Studio's answer
 * when it gave no managed copy (null when it did not answer): its home and
 * platform seed the search, and the copy it names joins the candidates, so a
 * stale Homebrew copy first on PATH still loses to a newer editor copy.
 */
async function lookForIt(
  projectPath: string | null,
  studio: StudioStatus | null,
): Promise<string | null> {
  const nav = navigatorPlatform();
  // HOME from Studio, else a login shell, else the project path. No shell
  // where the hints say Windows: most Windows machines have no bash.
  let home = studio !== null && studio.home !== '' ? studio.home : null;
  const windowsHint =
    asPlatform(studio?.platform) === 'win32' ||
    (projectPath !== null && looksWindows(projectPath)) ||
    nav === 'win32';
  if (home === null && !windowsHint) {
    const sh = await runCapture('bash', ['-lc', 'printf %s "$HOME"']);
    if (sh.startsWith('/')) home = sh;
  }
  home ??= homeFromProjectPath(projectPath);
  const platform =
    asPlatform(studio?.platform) ?? platformFromHome(home, nav, windowsHint);
  const win = platform === 'win32';
  // With Studio's answer in hand the page spawns nothing: Studio already
  // reported what the login shell runs first, with its version.
  const mayShell = !win && studio === null;

  const listing: Record<string, string[]> = {};
  const listed = home === null ? [] : cliListingDirs(home, platform);
  await Promise.all(
    listed.map(async (d) => {
      listing[d] = await listNames(d);
    }),
  );
  let onPath = '';
  if (mayShell) {
    const lookup =
      'PATH="$HOME/.local/bin:$PATH:/opt/homebrew/bin:/usr/local/bin" command -v claude';
    onPath = (await runCapture('bash', ['-lc', lookup])).split('\n')[0] ?? '';
  }
  const studioPath =
    studio?.path != null && isAbsoluteCliPath(studio.path) ? studio.path : null;
  const paths = [
    ...new Set([
      ...cliCandidates(home, listing, platform),
      ...(onPath.startsWith('/') ? [onPath] : []),
      ...(studioPath !== null ? [studioPath] : []),
    ]),
  ];
  const real = await Promise.all(paths.map(resolveFile));
  // Windows' launcher is a copy, so its path names no version: take the
  // newest the native installer keeps in its versions folder (inferred).
  const versionsDir =
    home === null
      ? null
      : under(home, '.local/share/claude/versions', platform);
  const newestInstalled =
    (versionsDir === null ? [] : (listing[versionsDir] ?? []))
      .map(parseCliVersion)
      .filter((v): v is string => v !== null)
      .sort(compareVersions)
      .at(-1) ?? null;
  const inferred: string[] = [];
  // Where an install lives names its version for most copies; run only the rest.
  const named = paths.map((path, i) => {
    if (path === studioPath && studio?.version) return studio.version;
    const r = real[i] ?? null;
    const v = versionFromPath(path) ?? (r === null ? null : versionFromPath(r));
    if (v === null && win && r !== null && isNativeLauncher(path, r)) {
      if (newestInstalled !== null) inferred.push(path);
      return newestInstalled;
    }
    return v;
  });
  const probed = mayShell
    ? await probeVersions(
        paths.filter((_, i) => real[i] !== null && named[i] === null),
      )
    : new Map<string, string>();
  const seen: CliSeen[] = paths.map((path, i) => ({
    path,
    // Studio saw its copy; trust that even if this bridge cannot stat it.
    exists: real[i] !== null || path === studioPath,
    version: probed.get(path) ?? named[i] ?? null,
    real: real[i] ?? null,
  }));
  const choice = chooseCli(seen);
  return remember(choice?.path ?? null, choice?.version ?? null, {
    source:
      studio === null
        ? 'page search (Studio did not answer)'
        : studioPath === null
          ? 'page search (Studio found none)'
          : 'page search (Studio named an unmanaged copy)',
    why: choice?.why ?? 'no Claude Code CLI found',
    platform,
    ...(choice !== null && inferred.includes(choice.path)
      ? { versionInferred: true }
      : {}),
    probed: probed.size,
    found: seen
      .filter((s) => s.exists)
      .map((s) => `${s.path}@${s.version ?? '?'}`),
  });
}

/**
 * The Claude Code CLI sessions should run: Studio's managed copy when it has
 * one (nothing probed), else the page's own search, seeded with whatever
 * Studio did say. Concurrent calls share one run.
 */
export function detectClaudeCli(
  projectPath: string | null,
): Promise<string | null> {
  if (inflight) return inflight;
  inflight = (async () => {
    const studio = await askStudio();
    if (studio?.path && studio.managed && isAbsoluteCliPath(studio.path))
      return remember(studio.path, studio.version, {
        source: 'Ugly Studio cli.status',
        managed: true,
        platform: studio.platform,
      });
    return lookForIt(projectPath, studio);
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

/** Synchronous read of the last answer for render paths (null until detectClaudeCli resolves). */
export function claudeCliPathCached(): string | null {
  return cached ?? null;
}

/** Path and version of the CLI sessions run (null until detectClaudeCli resolves). */
export function claudeCliInfoCached(): CliFound | null {
  return cachedInfo;
}
