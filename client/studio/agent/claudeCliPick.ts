// Which Claude Code CLI to run, as pure rules. A Mac often has several: an old
// Homebrew or native-installer copy and the newer one an editor extension keeps
// up to date. Taking the first one found ran a months-old CLI with an old
// default model (claude-opus-4-7) and no newer models, effort levels or
// ultracode. The rule: run the newest version found, wherever it lives.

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

/**
 * Paths worth asking for a version. `listing` holds the names in the folders
 * that need one (the native installer's versions, editor extensions); a
 * folder missing from it is skipped.
 */
export function cliCandidates(
  home: string | null,
  listing: Readonly<Record<string, readonly string[]>>,
): string[] {
  const out = ['/opt/homebrew/bin/claude', '/usr/local/bin/claude'];
  if (home === null) return out;
  out.push(`${home}/.local/bin/claude`);
  const versions = `${home}/.local/share/claude/versions`;
  for (const v of listing[versions] ?? [])
    if (parseCliVersion(v) !== null) out.push(`${versions}/${v}`);
  for (const rel of EDITOR_EXTENSION_DIRS) {
    const dir = `${home}/${rel}`;
    for (const name of listing[dir] ?? [])
      if (name.startsWith('anthropic.claude-code-'))
        out.push(`${dir}/${name}/resources/native-binary/claude`);
  }
  return out;
}

/** Folders `cliCandidates` wants listed. */
export function cliListingDirs(home: string): string[] {
  return [
    `${home}/.local/share/claude/versions`,
    ...EDITOR_EXTENSION_DIRS.map((d) => `${home}/${d}`),
  ];
}
