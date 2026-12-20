// Copy for a missing Codex CLI, in its own module so render paths can show it
// without loading the native bridge.

export const CODEX_INSTALLING = 'Installing Codex through Ugly Studio...';
export const CODEX_NOT_FOUND =
  'Codex was not found on this computer. Install it in Ugly Studio: Settings, Coding CLIs. Then start the session again.';

/** Studio tried to install Codex and could not. */
export function codexInstallFailed(message: string | undefined): string {
  const why = (message ?? '').trim().replace(/\.+$/, '') || 'no reason given';
  return `Ugly Studio could not install Codex: ${why}. Try Install in Ugly Studio Settings, Coding CLIs.`;
}
