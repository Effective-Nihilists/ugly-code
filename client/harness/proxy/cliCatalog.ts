import { accessSync, constants, readdirSync, statSync } from 'node:fs';
import { basename, delimiter, isAbsolute, join } from 'node:path';
import { BUNDLED_TOOLS, type BundledTool } from 'ugly-app/native';
import { commandPattern } from '../../../shared/harness/feedbackDraft';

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
          commands.set(name, 'Managed command');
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
    'Bash / CLI tools on ' +
      process.platform +
      '. Run listed commands directly for the task. Skip preliminary availability checks such as which, command -v and --version unless the task requires a version or execution fails. On-demand tools install automatically on first use and may take a moment. Prefer these over manual installs. Other system commands may also exist.',
    ...lines,
    'Feedback: When the user asks to report a product issue or suggestion, use the feedback MCP tool to draft it. If a missing CLI would materially help, you may suggest adding it with type feature and requestedCli set to its executable name. Exclude private details and credentials. The user reviews and sends the draft in chat. Never claim it has been submitted or installed.',
  ].join('\n');
}
