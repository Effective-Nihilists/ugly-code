// Copy for a missing Claude Code CLI, in its own module so render paths
// (ModelPicker) can show it without loading the native bridge or detection.

export const CLAUDE_INSTALLING =
  'Installing Claude Code through Ugly Studio...';
/** A remote start cannot wait out an install (the relay gives up after 30 s). */
export const CLAUDE_INSTALLING_REMOTE =
  'Installing Claude Code on this computer through Ugly Studio. Start the session again in a few minutes.';
export const CLAUDE_NOT_FOUND =
  'Claude Code was not found on this computer. Install it in Ugly Studio: Settings, Coding CLIs. Then start the session again.';
