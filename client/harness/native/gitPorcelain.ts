// `git status --porcelain -uall` for a session's repo, run from the page through
// the native process facade. Output is untrimmed (the leading status column is
// significant). Not a git repo, or any failure: top level is cwd and porcelain ''.
import { native } from 'ugly-app/native';

interface Run {
  code: number;
  stdout: string;
}

function run(args: string[], cwd: string): Promise<Run> {
  return new Promise((resolve) => {
    let stdout = '';
    try {
      const proc = native.process.spawn('git', args, { cwd });
      proc.onStdout((c) => (stdout += c));
      proc.onError(() => {
        resolve({ code: -1, stdout: '' });
      });
      proc.onExit((code) => {
        resolve({ code: code ?? -1, stdout });
      });
    } catch {
      resolve({ code: -1, stdout: '' });
    }
  });
}

export interface RepoStatus {
  /** Repo top level (paths in `porcelain` are relative to it), or cwd when not a repo. */
  root: string;
  porcelain: string;
}

export async function repoStatus(cwd: string): Promise<RepoStatus> {
  const top = await run(['rev-parse', '--show-toplevel'], cwd);
  const root = top.stdout.trim();
  if (top.code !== 0 || root === '') return { root: cwd, porcelain: '' };
  const st = await run(['status', '--porcelain', '-uall'], root);
  return { root, porcelain: st.code === 0 ? st.stdout : '' };
}
