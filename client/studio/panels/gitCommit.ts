// Git helpers shared by Studio's Git panel and the harness Changes view.
import { native } from 'ugly-app/native';

/** Run a git command in `cwd`; resolve { ok, out } (stdout, or stderr on fail). */
export function git(
  args: string[],
  cwd: string,
): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    try {
      const p = native.process.spawn('git', args, { cwd });
      p.onStdout((c) => (stdout += c));
      p.onStderr((c) => (stderr += c));
      p.onError((e) => {
        resolve({ ok: false, out: `${stderr}\n${e}` });
      });
      p.onExit((code) => {
        resolve({
          ok: code === 0,
          out: code === 0 ? stdout : `${stdout}${stderr}`.trim(),
        });
      });
    } catch (e) {
      console.error(
        '[GitPanel:git-spawn]',
        JSON.stringify({
          args,
          cwd,
          error: e instanceof Error ? e.message : String(e),
        }),
        e instanceof Error ? e.stack : undefined,
      );
      resolve({ ok: false, out: (e as Error).message });
    }
  });
}

const IDENTITY = ['-c', 'user.name=Ugly Studio', '-c', 'user.email=studio@ugly.bot'];

/**
 * Force-add `paths` and commit them with the Studio identity.
 *
 * Default (GitPanel): commits the whole index, so what the user staged is included.
 * `exact: true` (Changes view): paths are repo-root-relative and taken literally (no
 * globs), the commit runs from the repo top level, and only those paths are committed,
 * so anything else already staged stays staged.
 */
export async function commitFiles(
  cwd: string,
  paths: string[],
  message: string,
  opts: { exact?: boolean } = {},
): Promise<{ ok: boolean; out: string }> {
  if (opts.exact !== true) {
    const add = await git(['add', '-f', '--', ...paths], cwd);
    if (!add.ok) return add;
    return git([...IDENTITY, 'commit', '-m', message.trim()], cwd);
  }
  const top = await git(['rev-parse', '--show-toplevel'], cwd);
  if (!top.ok) return top;
  const root = top.out.trim();
  const add = await git(['--literal-pathspecs', 'add', '-f', '--', ...paths], root);
  if (!add.ok) return add;
  return git(
    ['--literal-pathspecs', ...IDENTITY, 'commit', '-m', message.trim(), '--', ...paths],
    root,
  );
}
