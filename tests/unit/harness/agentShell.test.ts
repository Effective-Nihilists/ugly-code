import { expect, it } from 'vitest';
import { agentShell } from '../../../client/harness/proxy/agentShell';

const bash = 'C:\\Studio Tools\\Git\\bin\\bash.exe';
const source = {
  Path: 'tools;System32;shims',
  UGLY_GIT_BASH: bash,
  UGLY_AUTH_TOKEN: 'private',
};

it.each(['claude', 'codex'] as const)(
  'keeps Studio Git Bash first for %s',
  (provider) => {
    const { env, instructions } = agentShell(
      provider,
      source,
      'win32',
      () => null,
      (p) => p === bash,
    );
    expect(env.PATH).toBe(
      'C:\\Studio Tools\\Git\\bin;C:\\Studio Tools\\Git\\usr\\bin;tools;System32;shims',
    );
    expect(env.Path).toBeUndefined();
    expect(env.UGLY_AUTH_TOKEN).toBeUndefined();
    expect(source.Path).toBe('tools;System32;shims');
    if (provider === 'claude') {
      expect(env.CLAUDE_CODE_SHELL).toBe(bash);
      expect(env.CLAUDE_CODE_GIT_BASH_PATH).toBe(bash);
      expect(env.CLAUDE_CODE_USE_POWERSHELL_TOOL).toBe('0');
    } else {
      expect(instructions).toContain('shell to "bash"');
      expect(env.CLAUDE_CODE_SHELL).toBeUndefined();
    }
  },
);

it('can use a previously installed Git on an older Studio host', () => {
  const { env } = agentShell(
    'claude',
    {},
    'win32',
    () => 'C:\\Studio Tools\\Git\\cmd\\git.exe',
    (p) => p === bash,
  );
  expect(env.SHELL).toBe(bash);
});

it('falls back without pointing Codex at WSL when Git Bash is missing', () => {
  const shell = agentShell(
    'codex',
    source,
    'win32',
    () => null,
    () => false,
  );
  expect(shell.instructions).toBeUndefined();
  expect(shell.args).toEqual([]);
  expect(shell.env.Path).toBe(source.Path);
});

it('preserves the Unix toolchain and supported shell preferences', () => {
  const env = { PATH: '/tools:/usr/bin:/shims', SHELL: '/bin/zsh' };
  expect(
    agentShell('claude', env, 'darwin', undefined, () => true).env
      .CLAUDE_CODE_SHELL,
  ).toBe('/bin/zsh');
  expect(
    agentShell('claude', { ...env, SHELL: '/bin/fish' }, 'linux').env
      .CLAUDE_CODE_SHELL,
  ).toBeUndefined();
  expect(agentShell('codex', env, 'darwin')).toEqual({
    env,
    args: ['-c', 'allow_login_shell=false'],
    instructions: undefined,
  });
});
