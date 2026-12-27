import type { ProxySnapshot } from '../../../shared/harness/types';

// Codex sends the result of /goal as a warning, including the pinned objective.
// Keep its usage in the panel and leave unrelated warnings in the transcript.
export function goalUsage(snap: ProxySnapshot): string | undefined {
  if (snap.harness !== 'codex' || !snap.goal) return undefined;
  const prefix = `Goal · active · ${snap.goal} · `;
  if (!snap.warning?.startsWith(prefix)) return undefined;
  const usage = snap.warning.slice(prefix.length);
  return /^\d+(?: \/ \d+)? tokens$/.test(usage) ? usage : undefined;
}
