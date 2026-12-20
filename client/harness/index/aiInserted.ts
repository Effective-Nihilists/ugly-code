// In-memory record of the @ai comments ugly-code itself inserted (user decision
// 2026-12-19). Never written to disk; lost when the index task restarts. Matches by
// absolute path + whitespace-collapsed body, so a comment the agent rewrites loses it.
export interface AiInsertedRecord {
  note(absPath: string, body: string, now: number): void;
  has(absPath: string, body: string): boolean;
}

function keyOf(absPath: string, body: string): string {
  return `${absPath}\u0000${body.replace(/\s+/g, ' ').trim()}`;
}

export function createInsertedRecord(max = 2000): AiInsertedRecord {
  // Map keeps insertion order; re-noting moves an entry to the newest end.
  const seen = new Map<string, number>();
  return {
    note(absPath, body, now) {
      const k = keyOf(absPath, body);
      seen.delete(k);
      seen.set(k, now);
      while (seen.size > max) {
        const oldest = seen.keys().next();
        if (oldest.done === true) break;
        seen.delete(oldest.value);
      }
    },
    has: (absPath, body) => seen.has(keyOf(absPath, body)),
  };
}

/**
 * The one record of this task: the desktop's index calls and the phone link share it,
 * so a comment inserted from a phone starts ticked on the desk too. In memory by design
 * (approved exception to "no module-level Maps"): one process, lost on restart.
 */
export const insertedRecord = createInsertedRecord();
