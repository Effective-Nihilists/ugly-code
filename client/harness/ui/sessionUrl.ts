// The URL of a session page, for opening it in a new tab (Cmd or Ctrl click).
import type { HarnessKind } from '../../../shared/harness/types';

export function sessionUrl(
  sessionId: string,
  cwd: string,
  harness?: HarnessKind,
): string {
  const q = new URLSearchParams({ cwd });
  if (harness === 'codex') q.set('h', 'codex');
  return `/s/${encodeURIComponent(sessionId)}?${q.toString()}`;
}

/** Starts a new session in `cwd` in a new browser or Studio tab. */
export function openNewSessionInNewTab(
  sessionId: string,
  cwd: string,
  harness?: HarnessKind,
): void {
  window.open(
    `${sessionUrl(sessionId, cwd, harness)}&new=1`,
    '_blank',
    'noopener',
  );
}

/** Opens a session in a new browser or Studio tab. */
export function openSessionInNewTab(
  sessionId: string,
  cwd: string,
  harness?: HarnessKind,
): void {
  window.open(sessionUrl(sessionId, cwd, harness), '_blank', 'noopener');
}
