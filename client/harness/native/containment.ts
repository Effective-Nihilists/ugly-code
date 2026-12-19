// Containment by real path. isInside is textual, so a symlink inside the repo that
// points elsewhere would pass it; this resolves links on both sides first. The cwd is
// resolved too, because it may itself sit under a link (/tmp is /private/tmp on macOS).
import { native } from 'ugly-app/native';
import { isInside } from '../assets/sessionAssets';

export type Realpath = (path: string) => Promise<string>;

/** The real path of `path` when it resolves inside the real cwd, else null (also null when it cannot be resolved). */
export async function resolveInside(
  path: string,
  cwd: string,
  realpath: Realpath = (p) => native.fs.realpath(p),
): Promise<string | null> {
  if (!isInside(path, cwd)) return null;
  let root = cwd;
  try {
    root = await realpath(cwd);
  } catch {
    root = cwd;
  }
  try {
    const real = await realpath(path);
    return isInside(real, root) ? real : null;
  } catch {
    return null;
  }
}
