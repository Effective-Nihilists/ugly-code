import { execFile } from 'node:child_process';
export class GitError extends Error {}
export function run(
  cwd: string,
  cmd: string,
  args: string[],
  input?: unknown,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = execFile(
      cmd,
      args,
      {
        cwd,
        timeout: cmd === 'git' ? 90000 : 30000,
        maxBuffer: 12 * 1024 * 1024,
        env: {
          ...process.env,
          GIT_ALLOW_PROTOCOL: 'https:ssh',
          GIT_TERMINAL_PROMPT: '0',
          GIT_SSH_COMMAND: 'ssh -o BatchMode=yes',
          GH_PROMPT_DISABLED: '1',
          GH_HOST: 'github.com',
        },
      },
      (err, out) => {
        if (err)
          reject(
            new GitError(
              cmd === 'gh'
                ? 'GitHub request failed. Check gh authentication, repository permissions and branch rules. Refresh before retrying.'
                : 'Git failed. Check the checkout, branch, credentials and destination.',
            ),
          );
        else resolve(out.replace(/\r?\n$/, ''));
      },
    );
    proc.stdin?.on('error', () => undefined);
    proc.stdin?.end(input === undefined ? '' : JSON.stringify(input));
  });
}
