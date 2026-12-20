// Which Claude Code CLI to run, as pure rules. A Mac often has several: an old
// Homebrew or native-installer copy and the newer one an editor extension keeps
// up to date. Taking the first one found ran a months-old CLI with an old
// default model (claude-opus-4-7) and no newer models, effort levels or
// ultracode. The rule: the native installer's launcher when it is there (it
// updates itself), else the newest version found, wherever it lives.

export { isAbsoluteCliPath } from '../../../shared/harness/cliPath';

/** "2.1.352 (Claude Code)" -> "2.1.352"; null when there is no version. */
export function parseCliVersion(out: string): string | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(out);
  return m ? m[0] : null;
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export interface CliFound {
  path: string;
  version: string;
}

/** The newest CLI that answered --version; null when none did. */
export function pickNewestCli(
  found: { path: string; version: string | null }[],
): CliFound | null {
  let best: CliFound | null = null;
  for (const f of found) {
    if (f.version === null) continue;
    if (best === null || compareVersions(f.version, best.version) > 0)
      best = { path: f.path, version: f.version };
  }
  return best;
}

/** Editor folders whose extensions may bundle Claude Code. */
export const EDITOR_EXTENSION_DIRS = [
  '.vscode/extensions',
  '.vscode-insiders/extensions',
  '.cursor/extensions',
  '.windsurf/extensions',
];

export type CliPlatform = 'darwin' | 'linux' | 'win32';

/** `rel` (written with `/`) under `home`, in the platform's separator. */
export function under(
  home: string,
  rel: string,
  platform: CliPlatform,
): string {
  return platform === 'win32'
    ? `${home}\\${rel.replaceAll('/', '\\')}`
    : `${home}/${rel}`;
}

/**
 * Paths worth asking for a version. `listing` holds the names in the folders
 * that need one (the native installer's versions, editor extensions); a
 * folder missing from it is skipped.
 */
export function cliCandidates(
  home: string | null,
  listing: Readonly<Record<string, readonly string[]>>,
  platform: CliPlatform,
): string[] {
  const win = platform === 'win32';
  const sep = win ? '\\' : '/';
  // Order is the preference when no version is known: the native installer
  // (it updates itself) before the Homebrew and /usr/local copies that go stale.
  const system = win
    ? []
    : [
        '/opt/homebrew/bin/claude',
        ...(platform === 'linux'
          ? ['/home/linuxbrew/.linuxbrew/bin/claude']
          : []),
        '/usr/local/bin/claude',
      ];
  if (home === null) return system;
  const exe = win ? 'claude.exe' : 'claude';
  const out = [under(home, `.local/bin/${exe}`, platform)];
  const versions = under(home, '.local/share/claude/versions', platform);
  for (const v of listing[versions] ?? [])
    if (parseCliVersion(v) !== null) out.push(`${versions}${sep}${v}`);
  for (const rel of EDITOR_EXTENSION_DIRS) {
    const dir = under(home, rel, platform);
    for (const name of listing[dir] ?? [])
      if (name.startsWith('anthropic.claude-code-'))
        out.push(
          `${dir}${sep}${name}${sep}resources${sep}native-binary${sep}${exe}`,
        );
  }
  // No npm `claude.cmd` on Windows: Node will not spawn a .cmd without a
  // shell, so the SDK cannot run it. Such a machine reads as "not found" and
  // gets Studio's install.
  return [...out, ...system];
}

/**
 * The version an install's path names, without running it: the native
 * installer's `versions/<v>` (`versions\<v>.exe` on Windows), an editor
 * extension's `anthropic.claude-code-<v>-<platform>` folder, Homebrew's
 * `Caskroom/claude-code/<v>/`. Null when the path names none.
 */
export function versionFromPath(path: string): string | null {
  const m =
    /[\\/]claude[\\/]versions[\\/](\d+\.\d+\.\d+)(?:\.exe)?(?:[\\/]|$)/.exec(
      path,
    ) ??
    /[\\/]anthropic\.claude-code-(\d+\.\d+\.\d+)(?:-|[\\/]|$)/.exec(path) ??
    /[\\/]claude-code[\\/](\d+\.\d+\.\d+)[\\/]/.exec(path);
  return m ? m[1] : null;
}

/**
 * The native installer's launcher: on macOS and Linux `~/.local/bin/claude`,
 * a link into `~/.local/share/claude/versions/`; on Windows
 * `~\.local\bin\claude.exe`, a copy (so no link to follow). A plain file at
 * the POSIX path is someone else's copy, not the launcher.
 */
export function isNativeLauncher(path: string, real: string | null): boolean {
  if (path.endsWith('\\.local\\bin\\claude.exe')) return true;
  return (
    path.endsWith('/.local/bin/claude') &&
    (real?.includes('/.local/share/claude/versions/') ?? false)
  );
}

export interface CliSeen {
  path: string;
  /** The binary is there (it resolved to a file). */
  exists: boolean;
  /** From `--version`, else from where it lives; null when unknown. */
  version: string | null;
  /** Where the path really is (its link target); null when not resolved. */
  real: string | null;
}

export interface CliChoice {
  path: string;
  version: string | null;
  why: string;
}

/**
 * Which CLI to run. The native installer's launcher, when it exists, always:
 * it is the copy Claude keeps updated itself (and Studio updates), so a newer
 * editor copy is only ahead for a moment, and its `versions/` targets are
 * never run directly. Otherwise the newest known version among copies that
 * exist (ties go to the earlier candidate). A copy whose version is unknown is
 * taken only when no copy's version is known, and then the first that exists,
 * in `cliCandidates` order. Null when none exists.
 */
export function chooseCli(seen: readonly CliSeen[]): CliChoice | null {
  const there = seen.filter((s) => s.exists);
  const launcher = there.find((s) => isNativeLauncher(s.path, s.real));
  if (launcher !== undefined)
    return {
      path: launcher.path,
      version: launcher.version,
      why: 'the native installer launcher',
    };
  const best = pickNewestCli(there);
  if (best !== null)
    return {
      ...best,
      why: `newest known version of ${there.filter((s) => s.version !== null).length} with a version (${there.length} found)`,
    };
  if (there.length === 0) return null;
  const first = there[0];
  return {
    path: first.path,
    version: null,
    why: `no version known for any of ${there.length} found; first in preference order`,
  };
}

/** Folders `cliCandidates` wants listed. */
export function cliListingDirs(home: string, platform: CliPlatform): string[] {
  return [
    under(home, '.local/share/claude/versions', platform),
    ...EDITOR_EXTENSION_DIRS.map((d) => under(home, d, platform)),
  ];
}
