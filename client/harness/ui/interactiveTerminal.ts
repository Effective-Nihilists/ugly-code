import { native } from 'ugly-app/native';

// Studio owns the focused PTY window, including all input and output. Never
// pipe passwords, codes or prompts through task calls or the client logger.
export async function runInteractiveTerminal(
  title: string,
  command: string,
  args: string[],
) {
  const { id, exitCode } = await native.terminal.run(command, args, { title });
  if (exitCode === 0) {
    await native.terminal.close(id).catch(() => undefined);
    return;
  }
  // Leave failures open so the user can read the CLI's explanation.
  throw new Error(
    exitCode === null
      ? 'Terminal closed.'
      : title + ' did not finish. Check the terminal and try again.',
  );
}
