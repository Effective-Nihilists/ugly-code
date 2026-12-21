/** A proxy task's status answers within this, or the task counts as silent. Studio's own
 *  limit on a task call is 30 s: far longer than a page or a phone waits. */
export const STATUS_TIMEOUT_MS = 1500;

/** `p`, or a rejection once `ms` have passed. */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`timed out after ${ms} ms`));
    }, ms);
  });
  return Promise.race([p, timeout]).finally(() => {
    clearTimeout(timer);
  });
}
