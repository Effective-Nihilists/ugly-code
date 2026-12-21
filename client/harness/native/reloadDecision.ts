// What to do with a disk check's result once it arrives. The answer is decided from the
// state at resolve time, not at request time: the user may have typed, or opened another
// file, while the stat or read was in flight.
export type ReloadDecision = 'apply' | 'flag' | 'skip';

export function shouldApplyReload(o: {
  dirtyNow: boolean;
  selectedNow: string | null;
  requestedPath: string;
  diskChanged: boolean;
}): ReloadDecision {
  if (o.selectedNow !== o.requestedPath) return 'skip';
  if (!o.diskChanged) return 'skip';
  return o.dirtyNow ? 'flag' : 'apply';
}

/** A Reload found no text to load: the file is gone, or not readable any more. */
export const RELOAD_FAILED =
  'It could not be read from disk. Your changes are still here.';
