import { execFile } from 'node:child_process';
import { BINARIES_ROOT, findTool } from 'ugly-app/native/server/binaries';

export class GitError extends Error {}
export function run(
  cwd: string,
  cmd: 'gh' | 'git',
  args: string[],
  input?: unknown,
): Promise<string> {
  return new Promise((resolve, reject) => {
    // Look up the CLI on every call so a running task sees a new Studio
    // installation. Never replay a failed write with another executable.
    const executable =
      cmd === 'gh' ? (findTool(BINARIES_ROOT, 'gh') ?? cmd) : cmd;
    const proc = execFile(
      executable,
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
        if (
          cmd === 'gh' &&
          (err?.code === 'ENOENT' || err?.code === 'EACCES')
        ) {
          reject(
            new GitError(
              'GitHub CLI is unavailable. Check Bundled tools in Ugly Studio on the selected computer.',
            ),
          );
          return;
        }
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
