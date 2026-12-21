// Marks the forks on the compare page seen while someone is watching: when
// watching starts, when a side finishes a turn, and when watching stops (they
// saw everything up to then). Home's "Fork finished" row and the phone push both
// read that seen time, so a fork watched here is not announced again.
import type { LookingSource } from './sessionController';

/** Well inside the push's 15 s grace, so a turn end watched here is marked first. */
export const WATCH_SEEN_MS = 5_000;

export function watchSeen(o: {
  ids: string[];
  looking: LookingSource;
  /** Last turn end per live session. */
  turnEnds: () => Promise<ReadonlyMap<string, number>>;
  mark: (sessionId: string, at: number) => void;
  now?: () => number;
}): () => void {
  const now = o.now ?? Date.now;
  const marked = new Map<string, number>();
  const mark = (id: string): void => {
    const at = now();
    marked.set(id, at);
    o.mark(id, at);
  };
  let was = o.looking.now();
  let stopped = false;
  if (was) o.ids.forEach(mark);

  const onChange = (): void => {
    const is = o.looking.now();
    if (is !== was) o.ids.forEach(mark);
    was = is;
  };
  const check = async (): Promise<void> => {
    if (!o.looking.now()) return;
    const ends = await o.turnEnds();
    if (stopped || !o.looking.now()) return;
    for (const id of o.ids)
      if ((ends.get(id) ?? -Infinity) > (marked.get(id) ?? -Infinity)) mark(id);
  };
  const off = o.looking.subscribe(onChange);
  const timer = setInterval(() => {
    check().catch((e: unknown) => {
      console.warn('compare: checking for finished forks failed', e);
    });
  }, WATCH_SEEN_MS);
  return () => {
    stopped = true;
    clearInterval(timer);
    off();
    if (was) o.ids.forEach(mark);
  };
}
