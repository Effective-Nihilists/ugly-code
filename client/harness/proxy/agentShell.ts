import { existsSync } from 'node:fs';
import { win32, posix } from 'node:path';
import { BINARIES_ROOT, findTool } from 'ugly-app/native/server/binaries';

// Codex resolves the requested shell by name even when given an absolute
// path. Keep Git Bash ahead of System32's WSL launcher, and keep Studio's
// tool directories and on-demand launchers on the inherited PATH.
export function agentShell(
  provider: 'codex' | 'claude',
  source: NodeJS.ProcessEnv,
  platform = process.platform,
  installedGit = () => findTool(BINARIES_ROOT, 'git'),
  exists = existsSync,
) {
  let env = { ...source };
  delete env.UGLY_AUTH_TOKEN;
  const args: string[] = [];
  let instructions: string | undefined;
  if (platform === 'win32') {
    // Older Studio hosts may already have installed Git for the terminal.
    const git = source.UGLY_GIT_BASH ? null : installedGit();
    const bash =
      source.UGLY_GIT_BASH ??
      (git && win32.resolve(win32.dirname(git), '../bin/bash.exe'));
    if (bash && win32.isAbsolute(bash) && exists(bash)) {
      const bin = win32.dirname(bash);
      const usr = win32.resolve(bin, '../usr/bin');
      // Windows treats environment keys case-insensitively.
      const entries = Object.entries(env);
      const path =
        source.PATH ??
        entries.find(([key]) => key.toUpperCase() === 'PATH')?.[1];
      env = Object.fromEntries(
        entries.filter(([key]) => key.toUpperCase() !== 'PATH'),
      );
      env.PATH = [bin, usr, path].filter(Boolean).join(';');
      env.SHELL = bash;
      if (provider === 'claude') {
        env.CLAUDE_CODE_GIT_BASH_PATH = bash;
        env.CLAUDE_CODE_SHELL = bash;
        env.CLAUDE_CODE_USE_POWERSHELL_TOOL = '0';
      } else {
        instructions =
          'Use Studio Git Bash for shell commands on Windows. For exec_command set shell to "bash" and login to false. If shell selection is unavailable, invoke bash.exe -c from the native shell. Use PowerShell only when specifically needed.';
      }
    }
  } else if (
    provider === 'claude' &&
    !env.CLAUDE_CODE_SHELL &&
    env.SHELL &&
    posix.isAbsolute(env.SHELL) &&
    ['bash', 'zsh'].includes(posix.basename(env.SHELL)) &&
    exists(env.SHELL)
  ) {
    env.CLAUDE_CODE_SHELL = env.SHELL;
  }
  // Login profiles can replace Studio's PATH (notably macOS path_helper).
  if (provider === 'codex' && (platform !== 'win32' || instructions)) {
    args.push('-c', 'allow_login_shell=false');
  }
  return { env, args, instructions };
}
