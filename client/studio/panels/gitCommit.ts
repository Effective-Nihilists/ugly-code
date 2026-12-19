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

/** Force-add `paths` and commit them with the Studio identity. */
export async function commitFiles(
  cwd: string,
  paths: string[],
  message: string,
): Promise<{ ok: boolean; out: string }> {
  const add = await git(['add', '-f', '--', ...paths], cwd);
  if (!add.ok) return add;
  return git(
    [
      '-c',
      'user.name=Ugly Studio',
      '-c',
      'user.email=studio@ugly.bot',
      'commit',
      '-m',
      message.trim(),
    ],
    cwd,
  );
}
