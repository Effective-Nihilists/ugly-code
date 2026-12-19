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

const STUDIO_NAME = 'Ugly Studio';
const STUDIO_EMAIL = 'studio@ugly.bot';

/**
 * `-c` overrides for the commit identity: the user's own git config (user.name /
 * user.email) wins; the Studio identity only fills in what is not set.
 */
export async function identityArgs(cwd: string): Promise<string[]> {
  const [name, email] = await Promise.all([
    git(['config', 'user.name'], cwd),
    git(['config', 'user.email'], cwd),
  ]);
  const args: string[] = [];
  if (!name.ok || name.out.trim() === '')
    args.push('-c', `user.name=${STUDIO_NAME}`);
  if (!email.ok || email.out.trim() === '')
    args.push('-c', `user.email=${STUDIO_EMAIL}`);
  return args;
}

/**
 * Force-add `paths` and commit them as the user (Studio identity only when unset).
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
    return git(
      [...(await identityArgs(cwd)), 'commit', '-m', message.trim()],
      cwd,
    );
  }
  const top = await git(['rev-parse', '--show-toplevel'], cwd);
  if (!top.ok) return top;
  const root = top.out.trim();
  const add = await git(
    ['--literal-pathspecs', 'add', '-f', '--', ...paths],
    root,
  );
  if (!add.ok) return add;
  return git(
    [
      '--literal-pathspecs',
      ...(await identityArgs(root)),
      'commit',
      '-m',
      message.trim(),
      '--',
      ...paths,
    ],
    root,
  );
}
