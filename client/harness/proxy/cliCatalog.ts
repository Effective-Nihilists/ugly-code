import { accessSync, constants, readdirSync, statSync } from 'node:fs';
import { basename, delimiter, isAbsolute, join } from 'node:path';
import { BUNDLED_TOOLS, type BundledTool } from 'ugly-app/native';
import { commandPattern } from '../../../shared/harness/cliRequest';

// Use the launchers shipped with this Studio build. This also discovers
// commands added after the framework version bundled with Ugly Code.
export function cliCatalog(path = process.env.PATH ?? '') {
  const dirs = path.split(delimiter).filter(isAbsolute);
  const commands = new Map<string, string>();
  const hidden = new Set([
    'postgres',
    'nats',
    'minio',
    'ugly-sim',
    'ugly-audiotap',
  ]);
  for (const tool of BUNDLED_TOOLS as readonly BundledTool[]) {
    if (!hidden.has(tool.name))
      commands.set(tool.exe ?? tool.name, tool.description);
  }
  commands.set('python', 'Python interpreter');
  commands.set('rustc', 'Rust compiler');
  commands.set('cargo', 'Rust package manager');
  for (const dir of dirs) {
    if (basename(dir) !== 'tool-shims') continue;
    try {
      for (const file of readdirSync(dir)) {
        const name = file.replace(/\.cmd$/i, '');
        if (
          commandPattern.test(name) &&
          !commands.has(name) &&
          !hidden.has(name)
        )
          commands.set(name, 'Studio CLI');
      }
    } catch {
      /* An older Studio may have no launchers. */
    }
  }
  const lines: string[] = [];
  const extensions =
    process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const [name, description] of commands) {
    const dir = dirs.find((d) =>
      extensions.some((ext) => {
        const file = join(d, name + ext);
        try {
          if (!statSync(file, { throwIfNoEntry: false })?.isFile())
            return false;
          accessSync(file, constants.X_OK);
          return true;
        } catch {
          return false;
        }
      }),
    );
    if (dir)
      lines.push(
        name +
          ' [' +
          (basename(dir) === 'tool-shims' ? 'on demand' : 'on PATH') +
          '] ' +
          description,
      );
  }
  return [
    'Studio CLI commands at session start on ' +
      process.platform +
      '. Run by name in the shell. On-demand launchers can install approved tools on first use. Other system commands may also exist.',
    ...lines,
  ].join('\n');
}
